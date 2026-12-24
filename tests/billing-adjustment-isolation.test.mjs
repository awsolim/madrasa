import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {compile,coverage,opening} from './helpers/opening-tuition.mjs';
import * as billing from '../src/lib/finance/billing-check.ts';
import * as months from '../src/lib/finance/billing-month.ts';
const source=await readFile(new URL('../src/lib/finance/check-stripe-billing.ts',import.meta.url),'utf8');
const exports={};
vm.runInNewContext(compile(source),{exports,Date,Map,Error,require:name=>{
 if(name==='server-only')return{};
 if(name.endsWith('/billing-check'))return billing;
 if(name.endsWith('/billing-month'))return months;
 if(name.endsWith('/invoice-coverage'))return coverage;
 if(name.endsWith('/opening-tuition'))return opening;
 if(name.endsWith('/cycle-adjustment-server')||name.endsWith('/supabase/service'))return{};
 throw Error(name);
}});
const start=Date.parse('2026-12-01T00:00:00Z')/1000,end=Date.parse('2027-01-01T00:00:00Z')/1000;
function fixture({paid=10000,metadata={program_id:'school',student_profile_id:'student'}}={}){
 const invoice={id:'invoice',status:'paid',total:paid,amount_paid:paid,amount_remaining:0,currency:'cad',created:start,status_transitions:{paid_at:start,finalized_at:start},discounts:[],lines:{has_more:false,data:[{amount:paid,parent:{type:'subscription_item_details'},period:{start,end}}]}};
 const subscription={id:'sub_student',status:'active',metadata,start_date:start,billing_cycle_anchor:start,items:{data:[{current_period_start:start,current_period_end:end,price:{currency:'cad',recurring:{interval:'month'}}}],has_more:false},lastResponse:{headers:{date:'Tue, 22 Dec 2026 18:00:00 GMT'}}};
 const stripe={subscriptions:{retrieve:async()=>subscription},invoices:{list:async()=>({data:[invoice],has_more:false})}};
 return adjustments=>exports.checkStripeBilling(stripe,'sub_student',undefined,Date.now()+25000,{value:'2026-12',timeZone:'UTC'},undefined,adjustments);
}
const pending={id:'adjustment',program_id:'school',student_profile_id:'fadwa',stripe_subscription_id:'sub_fadwa',kind:'tuition',status:'processing',month:'2026-12',created_at:'2026-12-19',tuition_change:{desiredCents:5000}};
test('another student\'s unfinished tuition change cannot turn a paid classmate into Check',async()=>{
 const result=await fixture()([pending]);assert.equal(result.group,'current');assert.equal(result.label,'Paid');assert.equal(result.bills.length,0);
});
test('the affected student still requires review; a same-month adjustment from another class does not apply',async()=>{
 const result=await fixture()([{...pending,student_profile_id:'student',stripe_subscription_id:'sub_student'}]);
 assert.equal(result.group,'review');assert.equal(result.label,'Tuition change pending');
 assert.equal((await fixture()([{...pending,student_profile_id:'student',program_id:'other-school'}])).group,'current');
});
test('another student\'s completed waiver cannot relabel a settled no-charge invoice',async()=>{
 const waiver={...pending,status:'applied',tuition_change:{desiredCents:0}};
 const unrelated=await fixture({paid:0})([waiver]);assert.notEqual(unrelated.label,'Waived');
 const own=await fixture({paid:0})([{...waiver,student_profile_id:'student',stripe_subscription_id:'sub_student'}]);assert.equal(own.label,'Waived');
});
test('legacy subscriptions without owner metadata require an exact subscription link',async()=>{
 const check=fixture({metadata:{}});
 assert.equal((await check([pending])).group,'current');
 assert.equal((await check([{...pending,stripe_subscription_id:'sub_student'}])).label,'Tuition change pending');
});
