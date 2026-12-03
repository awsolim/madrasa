import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import vm from 'node:vm';
import { paymentFailureAdvice } from '../src/lib/finance/payment-failure-advice.ts';
const code=ts.transpileModule(await readFile(new URL('../src/lib/email/payment-failed.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({paid=false,emailEnabled=true,child=false,foreignCustomer=false,processing=false,nextRetry=null}={}){
  const sent=[];
  const db={from(table){let key;const q={select(){return q},eq(k,v){if(k==='id')key=v;return q},maybeSingle:async()=>({data:table==='program_subscriptions'?{program_id:'class',student_profile_id:'child',parent_profile_id:'parent',stripe_customer_id:'cus_own'}:table==='profiles'?key==='parent'?{email:'parent@example.test',account_type:child?'child':'parent'}:{full_name:'Student Name'}:{email_enabled:emailEnabled}}),single:async()=>({data:{title:'Class',schedule_timezone:'UTC'}})};return q}};
  const stripe={invoices:{retrieve:async()=>({id:'in_own',status:paid?'paid':'open',amount_remaining:paid?0:10000,currency:'cad',customer:foreignCustomer?'cus_other':'cus_own',hosted_invoice_url:'https://invoice.stripe.com/i/own',next_payment_attempt:nextRetry})},invoicePayments:{list:async()=>({data:[{payment:{payment_intent:{created:1,status:processing?'processing':'requires_payment_method',last_payment_error:{decline_code:'insufficient_funds'}}}}]})}};
  const exports={};vm.runInNewContext(code,{exports,Intl,Date,Error,require:name=>{
    if(name==='server-only')return {};
    if(name.endsWith('/stripe/server'))return {getStripe:()=>stripe};
    if(name.endsWith('/finance/family-payments'))return{stripeId:v=>typeof v==='string'?v:v?.id,familyStripeOptions:()=>({})};
    if(name.endsWith('/finance/payment-reminder'))return{stripeInvoiceUrl:v=>v,paymentPeriod:()=>''};
    if(name.endsWith('/finance/invoice-coverage'))return{invoiceBillingCoverage:()=>({complete:false,periods:[]})};
    if(name.endsWith('/finance/payment-failure-advice'))return{paymentFailureAdvice};
    if(name==='./resend')return{escapeHtml:v=>v,renderEmailShell:params=>JSON.stringify(params),notificationPreferenceInstructionsHtml:'',notificationPreferenceInstructionsText:'',sendEmail:async p=>sent.push(p)};
    throw Error(name);
  }});
  return{sent,run:()=>exports.emailPayerPaymentFailure(db,{id:'in_own',attempt_count:2,parent:{subscription_details:{subscription:'sub_own'}}})};
}
test('failure goes to the payer, names the child and amount, and explains both recovery actions',async()=>{
  const h=fixture();await h.run();assert.equal(h.sent.length,1);
  const email=h.sent[0];assert.equal(email.to,'parent@example.test');assert.match(email.text,/Student Name/);assert.match(email.text,/\$100\.00/);assert.match(email.text,/insufficient funds/);assert.match(email.text,/Classes → this class → Payments → Update payment method/);assert.match(email.text,/https:\/\/invoice\.stripe\.com\/i\/own/);assert.equal(email.idempotencyKey,'payer-invoice-failed:in_own:2:parent');
});
test('already paid, processing, foreign-customer and opted-out emails are suppressed',async()=>{
  for(const options of [{paid:true},{processing:true},{foreignCustomer:true},{emailEnabled:false},{child:true}]){const h=fixture(options);await h.run();assert.equal(h.sent.length,0)}
});
test('failure instructions distinguish lost Link connections from insufficient funds',()=>{
  assert.match(paymentFailureAdvice({message:"The connection to the user's Link account has been closed."}),/replace your saved payment method/);
  assert.match(paymentFailureAdvice({decline_code:'insufficient_funds'}),/Make funds available/);
  assert.doesNotMatch(paymentFailureAdvice(),/insufficient funds|Link connection/);
});
test('email shows Stripe’s upcoming attempt with date and time without claiming a fixed cadence',async()=>{
  const nextRetry=Math.floor(Date.now()/1000)+2*86400;
  const h=fixture({nextRetry});await h.run();
  const expected=new Date(nextRetry*1000).toLocaleString('en-CA',{timeZone:'UTC',month:'long',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
  assert.ok(h.sent[0].text.includes(`Next automatic attempt: ${expected}`));
  assert.match(h.sent[0].text,/same unpaid bill/);assert.match(h.sent[0].text,/also pay it now/);
  assert.doesNotMatch(h.sent[0].text,/every two days|retries remaining/);
});
test('missing or elapsed retry dates do not falsely claim retries are exhausted',async()=>{
  for(const nextRetry of [null,Math.floor(Date.now()/1000)-60]){
    const h=fixture({nextRetry});await h.run();
    assert.match(h.sent[0].text,/retry date is not currently available/);
    assert.doesNotMatch(h.sent[0].text,/Next automatic attempt:|no more retries|final attempt/i);
  }
});
