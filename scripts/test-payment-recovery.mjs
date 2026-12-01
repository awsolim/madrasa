// Explicit sandbox-only contract check. No Supabase, real recipients, or live
// payments. Disposable Stripe records are removed in finally.
import Stripe from 'stripe';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
if (process.env.MADRASA_TEST_ENVIRONMENT !== 'true' || !process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_')) throw Error('Requires the isolated Stripe sandbox environment.');
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY,{timeout:12000,maxNetworkRetries:0});
const code=ts.transpileModule(await readFile(new URL('../src/lib/finance/complete-payment-method-update.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
let customer,product,subscription,session;
try {
  customer=await stripe.customers.create({name:'Disposable payment recovery test',metadata:{madrasa_test:'payment_recovery'}});
  product=await stripe.products.create({name:'Disposable payment recovery test'});
  const original=await stripe.paymentMethods.attach('pm_card_visa',{customer:customer.id});
  subscription=await stripe.subscriptions.create({customer:customer.id,default_payment_method:original.id,items:[{price_data:{currency:'cad',product:product.id,unit_amount:1000,recurring:{interval:'month'}}}]});
  const schedule=await stripe.subscriptionSchedules.create({from_subscription:subscription.id});
  await stripe.invoiceItems.create({customer:customer.id,amount:1000,currency:'cad',description:'Sandbox overdue balance'});
  let invoice=await stripe.invoices.create({customer:customer.id,subscription:subscription.id,auto_advance:false});
  invoice=await stripe.invoices.finalizeInvoice(invoice.id,{auto_advance:false});
  assert.equal(invoice.amount_remaining,1000);
  session=await stripe.checkout.sessions.create({mode:'setup',currency:'cad',customer:customer.id,metadata:{purpose:'subscription_payment_method_update',local_subscription_id:'local',operation_id:'op'},setup_intent_data:{metadata:{purpose:'subscription_payment_method_update',local_subscription_id:'local',operation_id:'op'}},success_url:'https://example.com/payments?method=updated',cancel_url:'https://example.com/payments?method=cancelled',custom_text:{submit:{message:'Save a method for an existing subscription. No new subscription or immediate charge.'}}});
  // Simulate the signed completion payload with a real successful SetupIntent.
  // Hosted Checkout UI itself still needs a browser/manual sandbox test.
  const intent=await stripe.setupIntents.create({customer:customer.id,payment_method:'pm_card_mastercard',confirm:true,automatic_payment_methods:{enabled:true,allow_redirects:'never'},metadata:{operation_id:'op'}});
  assert.equal(intent.status,'succeeded');
  const row={id:'local',program_id:'class',student_profile_id:'child',stripe_subscription_id:subscription.id,stripe_customer_id:customer.id};
  const db={from(table){const q={select(){return q},eq(){return q},update(){return q},single:async()=>({data:row}),maybeSingle:async()=>({data:{operation_id:'op',checkout_session_id:session.id,status:'pending',actor_profile_id:'parent'}}),then(yes,no){return Promise.resolve({error:null}).then(yes,no)}};return q},rpc:async()=>({data:true})};
  const exports={};
  vm.runInNewContext(code,{exports,Date,Error,require:name=>{
    if(name==='server-only')return{};
    if(name.endsWith('/stripe/server'))return{getStripe:()=>stripe,shouldUseStripeConnect:()=>false};
    if(name==='./family-payments')return{stripeId:v=>typeof v==='string'?v:v?.id??null,familyStripeOptions:()=>({timeout:8000,maxNetworkRetries:0}),verifiedFamilySubscription:()=>stripe.subscriptions.retrieve(subscription.id),canUpdateMethod:s=>['active','past_due','trialing','unpaid'].includes(s)};
    if(name==='./audit')return{recordFinanceAuditEvent:async()=>{}};
    throw Error(name);
  }});
  const before=await stripe.subscriptions.retrieve(subscription.id);
  await exports.completePaymentMethodUpdate({...session,status:'complete',setup_intent:intent.id},db);
  const after=await stripe.subscriptions.retrieve(subscription.id), refreshed=await stripe.invoices.retrieve(invoice.id), refreshedSchedule=await stripe.subscriptionSchedules.retrieve(schedule.id);
  assert.equal(after.default_payment_method,intent.payment_method);
  assert.equal(refreshed.default_payment_method,intent.payment_method);
  assert.equal(refreshedSchedule.default_settings.default_payment_method,intent.payment_method);
  assert.equal(refreshed.amount_remaining,1000,'method update must not collect the invoice');
  assert.equal(after.items.data[0].price.id,before.items.data[0].price.id);
  assert.equal(after.items.data[0].current_period_end,before.items.data[0].current_period_end);
  assert.deepEqual(refreshedSchedule.phases.map(p=>[p.start_date,p.end_date]),schedule.phases.map(p=>[p.start_date,p.end_date]));
  console.log('PASS: setup-only Checkout, existing subscription + invoice + schedule method updated, balance/price/dates unchanged.');
} finally {
  if(session?.status==='open')await stripe.checkout.sessions.expire(session.id).catch(()=>{});
  if(customer)await stripe.customers.del(customer.id);
  if(product)await stripe.products.update(product.id,{active:false});
}
