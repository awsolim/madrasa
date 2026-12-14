import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {compile,coverage} from './helpers/opening-tuition.mjs';
const model={};vm.runInNewContext(compile(await readFile(new URL('../src/lib/finance/payment-history.ts',import.meta.url),'utf8')),{exports:model});
const server={};vm.runInNewContext(compile(await readFile(new URL('../src/lib/finance/payment-history-server.ts',import.meta.url),'utf8')),{exports:server,Date,Map,require:n=>n==='server-only'?{}:n==='./invoice-coverage'?coverage:model});
const invoice=()=>({id:'in_child',number:'CLASS-002',status:'open',currency:'cad',total:6277,amount_paid:0,amount_remaining:6277,created:1797116400,due_date:null,status_transitions:{finalized_at:1797116400,paid_at:null},next_payment_attempt:1797375600,metadata:{},parent:{subscription_details:{subscription:'sub'}},lines:{has_more:false,data:[{amount:6277,parent:{type:'subscription_item_details'},period:{start:1797116400,end:1798815600}}]}});
test('invoice dates show actual coverage, rather than the following natural subscription period',()=>{
 const i=invoice();i.parent.subscription_details.metadata={calendar_alignment:'v1',calendar_alignment_phase:'bridge',calendar_alignment_bridge_start:'1797116400',calendar_alignment_bridge_end:'1798815600'};i.lines.data[0].parent.type='invoice_item_details';
 const b=server.paymentHistoryBill(i,[]);assert.equal(b.coverageVerified,true);assert.equal(b.periods[0].end,'2027-01-01T15:00:00.000Z');assert.equal(model.paymentBillLabel(b),'Unpaid');
});
test('a failed attempt remains in one bill, and a later success removes the resolution request',async()=>{
 const i=invoice(),pi={id:'pi',status:'succeeded',created:1,last_payment_error:null};
 const stripe={invoicePayments:{list:async()=>({has_more:false,data:[{status:'paid',payment:{type:'payment_intent',payment_intent:pi}}]})},charges:{list:async()=>({has_more:false,data:[{id:'failed',created:1797116400,status:'failed',amount_refunded:0,failure_code:'card_declined',failure_message:'declined',outcome:{reason:'insufficient_funds'}},{id:'paid',created:1797202800,status:'succeeded',amount_refunded:0}]})}};
 i.status='paid';i.amount_paid=6277;i.amount_remaining=0;i.status_transitions.paid_at=1797202800;
 const detail=await server.paymentHistoryDetails(stripe,i,server.paymentHistoryBill(i,[]));
 assert.equal(detail.attempts.length,2);assert.equal(detail.attempts[1].reason,'Bank reported insufficient funds.');assert.equal(detail.attempts[1].at,'2026-12-12T23:00:00.000Z');assert.equal(detail.instruction,null);assert.equal(model.paymentBillLabel(detail.bill),'Paid');
});
test('unknown reasons are never represented as insufficient funds; processing blocks instructions to pay again',()=>{
 assert.equal(model.reportedPaymentFailure(null),null);
 assert.match(model.reportedPaymentFailure({code:'card_declined'}),/without a specific reason/);
 const b=server.paymentHistoryBill(invoice(),[]);
 assert.match(model.paymentResolution(b,'Bank reported insufficient funds.',false),/add funds or use another payment method/);
 assert.match(model.paymentResolution(b,null,true),/Wait for confirmation/);
});
test('waived, externally paid, refunded and voided bills are distinct',()=>{
 const i=invoice();i.status='paid';i.amount_paid=6277;i.amount_remaining=0;
 assert.equal(model.paymentBillLabel(server.paymentHistoryBill(i,[{stripe_invoice_id:i.id,status:'applied',kind:'external'}])),'Paid externally');
 i.total=0;i.amount_paid=0;
 assert.equal(model.paymentBillLabel(server.paymentHistoryBill(i,[{stripe_invoice_id:i.id,status:'applied',kind:'waiver'}])),'Waived');
 i.amount_paid=6277;assert.equal(model.paymentBillLabel(server.paymentHistoryBill(i,[],6277)),'Refunded');
 i.status='void';assert.equal(model.paymentBillLabel(server.paymentHistoryBill(i,[])),'Voided');
});
test('duplicate invoice payment references do not double-count charge refunds, and truncated provider history is explicit',async()=>{
 const i=invoice(),pi={id:'pi',created:1,status:'succeeded'},payment={status:'paid',payment:{type:'payment_intent',payment_intent:pi}};let queries=0;
 const detail=await server.paymentHistoryDetails({invoicePayments:{list:async()=>({has_more:true,data:[payment,payment]})},charges:{list:async()=>{queries++;return{has_more:false,data:[{id:'charge',created:1,status:'succeeded',amount_refunded:1000}]}}}},i,server.paymentHistoryBill(i,[]));
 assert.equal(queries,1);assert.equal(detail.bill.refundedCents,1000);assert.equal(detail.attemptsComplete,false);
});
test('a tuition credit reduces the displayed bill; a verified full waiver never claims cash was paid',()=>{
 const i=invoice();i.status='paid';i.amount_paid=0;i.amount_remaining=0;i.pre_payment_credit_notes_amount=6277;
 const b=server.paymentHistoryBill(i,[{status:'applied',kind:'tuition',tuition_change:{desiredCents:0,credits:[{invoiceId:i.id,amountCents:6277}]}}]);
 assert.equal(model.paymentBillLabel(b),'Waived');assert.equal(b.paidCents,0);assert.equal(b.totalCents,0);assert.equal(b.creditedCents,6277);
 i.pre_payment_credit_notes_amount=1277;i.amount_paid=5000;
 const reduced=server.paymentHistoryBill(i,[]);assert.equal(reduced.totalCents,5000);assert.equal(reduced.paidCents,5000);
});

const routeCode=compile(await readFile(new URL('../src/app/api/programs/[programId]/finance/invoice-history/route.ts',import.meta.url),'utf8'));
const sid='00000000-0000-0000-0000-000000000009',eventId='00000000-0000-0000-0000-000000000010';
function harness({allowed=true,eventStudentMatch=true}={}){
 const calls=[];const i=invoice();
 const events=[{id:eventId,event_type:'payment_failed',metadata:{stripeInvoiceId:i.id}}];
 const db={auth:{getUser:async()=>({data:{user:{id:'teacher'}}})},from:table=>{const filters={};return{select(){return this},eq(k,v){filters[k]=v;return this},in(){return this},order(){return this},limit(){return this},then(resolve){calls.push([table,filters]);return Promise.resolve({data:table==='program_finance_audit_events'&&eventStudentMatch?events:[],error:null}).then(resolve)}}}};
 const exports={};vm.runInNewContext(routeCode,{exports,Response,Date,Map,Error,require:n=>{
  if(n.endsWith('/supabase/service'))return{createSupabaseServiceClient:()=>db};if(n.endsWith('/finance/auth'))return{requireProgramFinanceAccess:async()=>allowed?{ok:true}:{ok:false,status:403,error:'Denied'}};
  if(n.endsWith('/payment-standing'))return{loadPaymentStanding:async()=>{calls.push(['provider']);return{invoices:new Map([[i.id,i]]),stripe:{},check:{group:'attention',explanation:''}}}};
  if(n.endsWith('/cycle-adjustment-server'))return{readCycleAdjustments:async()=>[]};if(n.endsWith('/payment-history-server'))return{...server,paymentHistoryDetails:async()=>{calls.push(['detail']);return{bill:server.paymentHistoryBill(i,[]),attempts:[]}}};throw Error(n);
 }});
 return{calls,run:(body={},guest=false)=>exports.POST(new Request('https://app/api/invoice-history',{method:'POST',headers:guest?{}:{authorization:'Bearer test'},body:JSON.stringify({studentProfileId:sid,...body})}),{params:Promise.resolve({programId:'class'})})};
}
test('unauthorized callers cannot read history or make provider requests',async()=>{
 for(const [h,guest] of [[harness(),true],[harness({allowed:false}),false]]){assert.ok([401,403].includes((await h.run({},guest)).status));assert.equal(h.calls.length,0)}
});
test('a forged invoice ID is rejected before invoice details can be fetched',async()=>{
 const h=harness();assert.equal((await h.run({invoiceId:'in_someone_else'})).status,404);assert.equal(h.calls.some(c=>c[0]==='detail'),false);
});
test('old notifications resolve their invoice only through scoped student events',async()=>{
 const h=harness();const response=await h.run({financeEventId:eventId});assert.equal(response.headers.get('cache-control'),'private, no-store');assert.equal((await response.json()).focusInvoiceId,'in_child');
 assert.ok(h.calls.filter(c=>c[0]==='program_finance_audit_events').every(c=>c[1].student_profile_id===sid&&c[1].program_id==='class'));
 const other=harness({eventStudentMatch:false});assert.equal((await(await other.run({financeEventId:eventId})).json()).focusInvoiceId,null);
});
