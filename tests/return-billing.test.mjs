import { sectionPolicy } from "./helpers/section-transition.mjs";
import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import vm from 'node:vm';import {compile} from './helpers/opening-tuition.mjs';
import * as months from '../src/lib/finance/billing-month.ts';import * as applications from '../src/lib/programs/applications.ts';import {createHash} from 'node:crypto';
const code=compile(await readFile(new URL('../src/lib/programs/re-enrollment-server.ts',import.meta.url),'utf8'));
function fixture({status='canceled',paid=10000,current=true,storedPaid=10000,pending=[]}={}){
 const dates={start:Date.parse('2026-12-01T00:00:00Z')/1000,end:Date.parse('2027-01-01T00:00:00Z')/1000};
 const coverage={id:'invoice',status:'paid',paidCents:storedPaid,refundedCents:0,start:new Date(dates.start*1000).toISOString(),end:new Date(dates.end*1000).toISOString()};
 const history=[{id:'old',stripe_subscription_id:'sub_old',status:'ended',stripe_checkout_session_id:null},...(current?[{id:'return',returning_enrollment_id:'enrollment',return_context:{month:'2026-12',timeZone:'UTC',coverage:[JSON.parse(JSON.stringify(coverage,Object.keys(coverage).sort()))]}}]:[])];
 const db={from:table=>({select(){return this},eq(){return this},in(){return this},async limit(){return{data:table==='program_payment_terms'?history:table==='program_cycle_adjustments'?pending:[],error:null}},async maybeSingle(){return{data:table==='enrollments'?{id:'enrollment',status:'withdrawn'}:{stripe_subscription_id:'sub_old',stripe_customer_id:'cus',payment_terms_id:'old'},error:null}}})};
 const exports={};vm.runInNewContext(code,{exports,Date,Map,Set,JSON,Error,require:n=>{if(n.endsWith('/section-transition'))return sectionPolicy;if(n==='server-only')return{};if(n==='node:crypto')return{createHash};if(n.endsWith('/stripe/server'))return{shouldUseStripeConnect:()=>false,getStripe:()=>({subscriptions:{retrieve:async()=>({id:'sub_old',status,customer:'cus',metadata:{program_id:'class',student_profile_id:'student'}})}})};if(n.endsWith('/billing-month'))return months;if(n.endsWith('/payment-standing'))return{loadPaymentStanding:async()=>({invoices:new Map([['invoice',{id:'invoice',status:'paid',amount_paid:paid,dates}]]),stripe:{},check:{bills:[]}})};if(n.endsWith('/invoice-coverage'))return{invoiceBillingCoverage:i=>({complete:true,periods:[i.dates]})};if(n.endsWith('/payment-history-server'))return{paymentHistoryBill:()=>({}),paymentHistoryDetails:async()=>({processing:false,attemptsComplete:true,bill:{refundedCents:0}})};throw Error(n)}});
 return()=>exports.assertReturnBilling(db,'class','student','enrollment',current?'return':undefined);
}
test('a reviewed return accepts JSONB key ordering and verifies that the prior subscription ended',async()=>{
 assert.deepEqual(Array.from((await fixture()()).priorSubscriptionIds),['sub_old']);
 await assert.rejects(fixture({status:'active'})(),/has not ended/);
});
test('a changed earlier payment blocks a stale invitation before another payment can be collected',async()=>{
 await assert.rejects(fixture({paid:15000})(),/Earlier payments changed/);
});
test('an unfinished tuition change explains which month and where to resolve it without bypassing the blocker',async()=>{
 await assert.rejects(fixture({pending:[{id:'pending',kind:'tuition',month:'2026-12'}]})(),error=>error.name==="PendingReturnTuitionError"&&error.month==="2026-12"&&/December 2026/.test(error.message));
});
test('a pending return is awaiting payment, rather than showing the ended historical subscription',()=>{
 const r={status:'approved',admission_completed_at:null,payment_terms_id:'new',payment_bypassed:false,payment_bypass_external:false};
 assert.equal(applications.getApplicationPaymentStatus(r,{is_paid:true},{status:'canceled',payment_terms_id:'old'}),'payment_required');
 assert.equal(applications.getApplicationRowStatusLabel('approved_confirmation_required','payment_required'),'Approved — Waiting Payment');
});
