// Contract tests against disposable Stripe sandbox records. No Supabase access.
import Stripe from 'stripe';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { createHash } from 'node:crypto';
import * as months from '../src/lib/finance/billing-month.ts';
if (process.env.MADRASA_TEST_ENVIRONMENT !== 'true' || !process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_')) throw Error('Requires the isolated Stripe sandbox environment.');
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { timeout: 15000, maxNetworkRetries: 0 });
const compile=async path=>ts.transpileModule(await readFile(new URL(path,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const coverage={};vm.runInNewContext(await compile('../src/lib/finance/invoice-coverage.ts'),{exports:coverage});
const helper={};vm.runInNewContext(await compile('../src/lib/finance/cycle-adjustment-server.ts'),{exports:helper,Date,Intl,require:name=>{
  if(name==='server-only')return{};if(name==='node:crypto')return{createHash};if(name.endsWith('/stripe/server'))return{getStripe:()=>stripe,shouldUseStripeConnect:()=>false};if(name==='./billing-month')return months;if(name==='./invoice-coverage')return coverage;throw Error(name);
}});
const db={rpc:async()=>({data:true,error:null}),from:()=>({update(){return this;},eq(){return Promise.resolve({error:null});}})};
let customer,product,clock;const coupons=[];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function advance(time){
  await stripe.testHelpers.testClocks.advance(clock.id,{frozen_time:time});
  for(let i=0;i<45;i++){const state=await stripe.testHelpers.testClocks.retrieve(clock.id);if(state.status==='ready')return;await sleep(1000);}
  throw Error('Sandbox test clock did not finish advancing.');
}
try{
  clock=await stripe.testHelpers.testClocks.create({frozen_time:Math.floor(Date.now()/1000),name:'Disposable cycle adjustment test'});
  customer=await stripe.customers.create({name:'Disposable cycle adjustment test',test_clock:clock.id,metadata:{madrasa_test:'cycle_adjustments'}});
  product=await stripe.products.create({name:'Disposable cycle adjustment test'});
  const price=await stripe.prices.create({product:product.id,currency:'cad',unit_amount:1000,recurring:{interval:'month'}});
  for(const kind of ['waiver','external']){
    const sub=await stripe.subscriptions.create({customer:customer.id,items:[{price:price.id}],payment_behavior:'default_incomplete'});
    const invoice=await stripe.invoices.retrieve(typeof sub.latest_invoice==='string'?sub.latest_invoice:sub.latest_invoice.id);
    const op={id:crypto.randomUUID(),target:'invoice',kind,stripe_subscription_id:sub.id,stripe_invoice_id:invoice.id,stripe_account_id:null,amount_cents:invoice.amount_remaining,reason:'Disposable sandbox exception'};
    await helper.applyCycleAdjustment(db,op);
    const settled=await stripe.invoices.retrieve(invoice.id);
    assert.equal(settled.status,'paid');assert.equal(settled.amount_remaining,0);
    if(kind==='waiver')assert.equal(settled.amount_paid,0);
    else {assert.equal(settled.amount_paid,1000);const payments=await stripe.invoicePayments.list({invoice:settled.id,limit:10,expand:['data.payment.payment_record']});console.log('External receipt fields:',JSON.stringify({legacyFlag:settled.paid_out_of_band??null,offStripe:settled.amount_paid_off_stripe??null,amountPaid:settled.amount_paid,payments:payments.data.map(p=>({status:p.status,type:p.payment.type,record:p.payment.payment_record&&typeof p.payment.payment_record!=='string'?{type:p.payment.payment_record.payment_method_details?.type,status:p.payment.payment_record.status}:null}))}));}
    await stripe.subscriptions.cancel(sub.id);
    console.log(`Verified ${kind}: invoice settled, no replacement subscription.`);
  }
  const pm=await stripe.paymentMethods.attach('pm_card_visa',{customer:customer.id});
  let sub=await stripe.subscriptions.create({customer:customer.id,default_payment_method:pm.id,items:[{price:price.id}]});
  const preview=await stripe.invoices.createPreview({subscription:sub.id});const range=preview.lines.data[0].period;
  const op={id:crypto.randomUUID(),target:'next',kind:'waiver',stripe_subscription_id:sub.id,stripe_account_id:null,amount_cents:preview.amount_due,reason:'One month only',month:months.billingMonth(range.start*1000,'UTC'),period_start:new Date(range.start*1000).toISOString(),period_end:new Date(range.end*1000).toISOString()};
  coupons.push(`madrasa_cycle_${op.id}`);
  await helper.applyCycleAdjustment(db,op);
  assert.equal((await stripe.invoices.createPreview({subscription:sub.id})).amount_due,0);
  console.log('Verified next-invoice preview is zero. Advancing disposable test clock.');
  await advance(range.start+3*3600);
  sub=await stripe.subscriptions.retrieve(sub.id);
  let invoices=await stripe.invoices.list({subscription:sub.id,limit:10,expand:['data.discounts.source.coupon']});
  assert.ok(invoices.data.some(i=>i.billing_reason==='subscription_cycle'&&i.total===0));
  const next=await stripe.invoices.createPreview({subscription:sub.id});
  assert.equal(next.amount_due,1000);
  await advance(sub.items.data[0].current_period_end+3*3600);
  invoices=await stripe.invoices.list({subscription:sub.id,limit:10});
  assert.ok(invoices.data.some(i=>i.billing_reason==='subscription_cycle'&&i.total===1000));
  console.log('Verified waived cycle is $0 and the following cycle returns to the normal $10 price.');
}finally{
  if(clock)await stripe.testHelpers.testClocks.del(clock.id);
  else if(customer)await stripe.customers.del(customer.id);
  for(const coupon of coupons)await stripe.coupons.del(coupon).catch(()=>{});
  if(product)await stripe.products.update(product.id,{active:false});
}
