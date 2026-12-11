import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {createHash} from 'node:crypto';
import * as months from '../src/lib/finance/billing-month.ts';
import {checkSubscriptionBilling} from '../src/lib/finance/billing-check.ts';
import {opening} from './helpers/opening-tuition.mjs';
const compile=path=>readFile(new URL(path,import.meta.url),'utf8').then(source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText);
const code=await compile('../src/lib/finance/cycle-adjustment-server.ts');
const coverage={};vm.runInNewContext(await compile('../src/lib/finance/invoice-coverage.ts'),{exports:coverage,require:()=>opening});
const start=Date.parse('2026-12-01T15:00:00Z')/1000,end=Date.parse('2027-01-01T15:00:00Z')/1000;
class TestClock extends Date { static now(){return Date.parse('2026-11-27T18:00:00Z');} }
function harness({kind='waiver',target='invoice',processing=false,paid=false,lease=true,failProvider=false}={}){
  const writes=[],provider=[],op={id:'op',program_id:'class',student_profile_id:'child',stripe_subscription_id:'sub',stripe_invoice_id:'in_due',stripe_account_id:'acct_school',target,kind,amount_cents:10000,currency:'cad',period_start:new Date(start*1000).toISOString(),period_end:new Date(end*1000).toISOString(),reason:'Approved exception',month:'2026-12',status:'processing'};
  const invoice={id:'in_due',status:paid?'paid':'open',amount_remaining:paid?0:10000,amount_paid:paid?10000:0,parent:{subscription_details:{subscription:'sub'}},discounts:[]};
  const stripe={invoicePayments:{list:async()=>({has_more:false,data:processing?[{payment:{payment_intent:{status:'processing'}}}]:invoice.amount_paid_off_stripe?[{id:'inpay_external',status:'paid',amount_paid:10000,payment:{type:'payment_record'}}]:[]})},invoices:{retrieve:async()=>invoice,pay:async(_id,value,options)=>{provider.push(['pay',value,options]);if(failProvider)throw Error('Timeout');invoice.status='paid';invoice.amount_remaining=0;invoice.amount_paid=10000;invoice.amount_paid_off_stripe=10000;return invoice;},createPreview:async()=>({lines:{data:[{period:{start,end}}]},amount_due:10000,total:10000,starting_balance:0})},creditNotes:{list:async()=>({data:[],has_more:false}),create:async(value,options)=>{provider.push(['credit',value,options]);invoice.status='paid';invoice.amount_remaining=0;return{id:'cn_test'};}},coupons:{create:async(value,options)=>{provider.push(['coupon',value,options]);return{id:value.id};}},subscriptions:{retrieve:async()=>({id:'sub',status:'active',discounts:[]}),update:async(_id,value,options)=>{provider.push(['subscription',value,options]);return{};}}};
  stripe.invoices.list=async()=>({data:[],has_more:false});
  stripe.coupons.retrieve=async()=>{throw Object.assign(Error('Not found'),{code:'resource_missing'});};
  const db={rpc:async()=>({data:lease,error:null}),from:()=>({update(value){writes.push(value);return this;},eq(){return Promise.resolve({error:null});}})};
  const exports={};vm.runInNewContext(code,{exports,Date:TestClock,Intl,require:name=>{
    if(name==='server-only')return{};if(name==='node:crypto')return{createHash};if(name.endsWith('/stripe/server'))return{getStripe:()=>stripe,shouldUseStripeConnect:()=>true};if(name==='./billing-month')return months;if(name==='./invoice-coverage')return coverage;throw Error(name);
  }});
  return{op,db,stripe,writes,provider,run:()=>exports.applyCycleAdjustment(db,op),exports};
}
test('invoice waiver creates a full credit note with stable idempotency and correct connected account',async()=>{
  const h=harness();await h.run();assert.equal(h.provider[0][0],'credit');assert.equal(h.provider[0][1].amount,10000);assert.equal(h.provider[0][2].stripeAccount,'acct_school');assert.equal(h.provider[0][2].idempotencyKey,'cycle:op:credit');assert.equal(h.writes[0].status,'applied');
});
test('external receipt settles only the existing bill, never cancels or replaces the subscription',async()=>{
  const h=harness({kind:'external'});await h.run();assert.equal(h.provider.length,1);assert.equal(h.provider[0][0],'pay');assert.equal(h.provider[0][1].paid_out_of_band,true);assert.equal(h.writes[0].status,'applied');
});
test('in-flight payment, already-paid invoice and a duplicate lease all block provider mutations',async()=>{
  for(const options of [{processing:true},{paid:true},{lease:false}]){const h=harness(options);await assert.rejects(h.run());assert.equal(h.provider.length,0);assert.equal(h.writes.length,0);}
});
test('an uncertain provider outcome remains pending rather than falsely reporting a waiver',async()=>{
  const h=harness({kind:'external',failProvider:true});await assert.rejects(h.run(),/Timeout/);assert.equal(h.writes.length,0);
});
test('next payment gets a once-only discount, with no billing anchor, price or cancellation changes',async()=>{
  const h=harness({target:'next'});await h.run();assert.equal(h.provider[0][1].duration,'once');assert.equal(h.provider[0][1].percent_off,100);const update=h.provider[1][1];assert.deepEqual(Object.keys(update).sort(),['discounts','proration_behavior']);assert.equal(h.writes[0].status,'scheduled');
});
test('settled waivers and external receipts have explicit labels without hiding another unpaid invoice',()=>{
  const sub={status:'active',paused:false,cancelAtPeriodEnd:false,periodStart:start,periodEnd:end,firstChargeAt:null};
  const bill={id:'in_due',status:'paid',amountRemaining:0,amountPaid:0,currency:'cad',dueAt:start,paidAt:start,periods:[{start,end}],periodStart:start,periodEnd:end,settlement:'waiver'};
  assert.equal(checkSubscriptionBilling(sub,[bill],true,start+86400).label,'Waived');
  assert.equal(checkSubscriptionBilling(sub,[{...bill,amountPaid:10000,settlement:'external'}],true,start+86400).label,'Paid externally');
  assert.equal(checkSubscriptionBilling(sub,[bill,{...bill,id:'old',status:'open',amountRemaining:10000}],true,start+86400).group,'attention');
});
test('a credit note that succeeded before a timeout is recovered without issuing another credit',async()=>{
  const h=harness();const invoice=await h.stripe.invoices.retrieve();invoice.status='paid';invoice.amount_remaining=0;
  h.stripe.creditNotes.list=async()=>({has_more:false,data:[{id:'cn_original',status:'issued',amount:10000,metadata:{cycle_adjustment_id:'op'}}]});
  await h.run();assert.equal(h.provider.length,0);assert.equal(h.writes[0].provider_ref,'cn_original');assert.equal(h.writes[0].status,'applied');
});
test('a confirmed external receipt is recoverable, while a card settlement cannot be relabeled as an e-transfer',async()=>{
  const h=harness({kind:'external',paid:true});const invoice=await h.stripe.invoices.retrieve();invoice.amount_paid_off_stripe=10000;
  await h.run();assert.equal(h.provider.length,0);assert.equal(h.writes[0].provider_ref,'inpay_external');
  const card=harness({kind:'external',paid:true});await assert.rejects(card.run(),/invoice changed/);assert.equal(card.writes.length,0);
});
test('a next-cycle discount consumed before a timeout is reconciled against its exact invoice period',async()=>{
  const h=harness({target:'next'});h.stripe.invoices.list=async()=>({has_more:false,data:[{id:'in_waived',status:'paid',total:0,amount_paid:0,discounts:[{source:{coupon:'madrasa_cycle_op'}}],lines:{has_more:false,data:[{parent:{type:'subscription_item_details'},period:{start,end}}]}}]});
  await h.run();assert.equal(h.provider.length,0);assert.equal(h.writes[0].status,'applied');assert.equal(h.writes[0].stripe_invoice_id,'in_waived');
});
