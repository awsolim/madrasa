import test from 'node:test';
import assert from 'node:assert/strict';
import {monthServer,monthTuition} from './helpers/month-tuition.mjs';
import {opening,coverage} from './helpers/opening-tuition.mjs';
const start=Date.parse('2026-12-01T00:00:00Z')/1000,end=Date.parse('2027-01-01T00:00:00Z')/1000;
const base={source:'subscription',month:'2026-12',firstMonth:'2026-12',currentMonth:'2026-12',timeZone:'UTC',tuitionCents:2000,paidCents:2000,monthlyCents:10000,programTitle:'Quran',studentName:'Child',requestId:'request',termsId:'terms',subscriptionId:'sub',customerId:'cus',accountId:'acct',previousId:null,invoices:[],opening:null,needsExactAgreement:false,fingerprint:'fixture'};
test('the teacher sets total month tuition; paid money is subtracted instead of charged twice',()=>{
 const c=monthTuition.monthTuitionChange(base,10000);assert.equal(c.desiredCents-c.tuitionCents,8000);assert.equal(c.desiredCents-c.paidCents,8000);
 assert.throws(()=>monthTuition.monthTuitionChange(base,1000),/refund separately/);
 assert.throws(()=>monthTuition.monthTuitionChange(base,2025),/at least \$0.50/);
 for(const amount of [-1,1,50.5,NaN,Infinity,1000001])assert.throws(()=>monthTuition.monthTuitionChange(base,amount));
});
test('reductions credit only the remaining unpaid amount and cannot refund an already paid amount',()=>{
 const snapshot={...base,tuitionCents:10000,paidCents:2000,invoices:[{id:'invoice',status:'open',totalCents:10000,paidCents:2000,remainingCents:8000,creditedCents:0,canCredit:true}]};
 const c=monthTuition.monthTuitionChange(snapshot,5000);assert.equal(c.credits.length,1);assert.equal(c.credits[0].amountCents,5000);assert.equal(c.desiredCents-c.paidCents,3000);
 assert.throws(()=>monthTuition.monthTuitionChange(snapshot,0),/refund separately/);
});
test('pending registration can waive an earlier month without waiving later tuition',()=>{
 const p=opening.parseOpeningTuition({month:'2026-11',amountCents:10000,settlement:'due',monthAmounts:{'2026-12':0}});
 const plan=opening.openingTuitionPlan(p,10000,'UTC',new Date('2027-01-10T18:00:00Z'));
 assert.equal(plan.totalCents,20000);assert.equal(plan.months[1].settlement,'waiver');assert.equal(plan.months[2].amountCents,10000);
 assert.throws(()=>opening.parseOpeningTuition({...p,monthAmounts:{'2026-10':0}}));
});

function harness({paid=2000,total=2000,remaining=0,source='subscription',processing=false,customerBalance=0,refund=false,earlier=null,currentStart=start,pendingItems=false,paidBeforeCredit=false,creditError=false}={}){
 const calls=[],writes=[],records=[];
 const invoice={id:'original',status:remaining?'open':'paid',total,amount_paid:paid,amount_remaining:remaining,pre_payment_credit_notes_amount:0,post_payment_credit_notes_amount:0,currency:'cad',metadata:{},customer:'cus',parent:{subscription_details:{subscription:'sub'}},lines:{has_more:false,data:[{amount:total,parent:{type:'subscription_item_details'},period:{start,end}}]},status_transitions:{paid_at:paid?start+86400:null}};
 const invoices=[invoice],notes=[];
 const terms={id:'terms',opening_tuition:source==='registration'?{month:'2026-12',amountCents:10000,settlement:'due'}:null,amount_cents:10000,payment_type:'monthly',monthly_billing_timezone:'UTC',stripe_subscription_id:source==='registration'?null:'sub'};
 const request={id:'request',program_id:'class',student_profile_id:'child',status:'approved',payment_terms_id:'terms',requested_at:'2026-12-01T12:00:00Z',admission_completed_at:source==='registration'?null:'2026-12-01T13:00:00Z'};
 const local={stripe_subscription_id:source==='registration'?null:'sub',stripe_customer_id:'cus',stripe_account_id:'acct',payment_type:'monthly',amount_cents:10000,enrollment_request_id:'request',payment_terms_id:'terms'};
 const db={rpc:async(name,args)=>{calls.push(['rpc',name,args]);if(name==='set_registration_month_tuition')terms.opening_tuition=args.p_opening;return{data:true,error:null}},from(table){
  let update=null;return{select(){return this},eq(){return this},not(){return this},order(){return this},
   async limit(){return{data:table==='program_cycle_adjustments'?records:table==='program_payment_terms'?[terms,...(earlier?[{stripe_subscription_id:'old'}]:[])]:[],error:null}},
   update(value){update=value;writes.push(value);return this},
   async maybeSingle(){return{data:table==='program_subscriptions'?local:table==='enrollment_requests'?request:table==='program_payment_terms'?terms:null,error:null}},
   async single(){return{data:table==='programs'?{id:'class',mosque_id:'masjid',title:'Quran',monthly_billing_anchor:'first_of_month',schedule_timezone:'UTC',lifecycle_status:'active'}:table==='profiles'?{full_name:'Child'}:table==='mosques'?{stripe_account_id:'acct'}:terms,error:null}},
   then(resolve){return Promise.resolve({error:null,data:update}).then(resolve)},
  }}
 };
 const stripe={subscriptions:{retrieve:async id=>id==='old'?earlier.subscription:({id:'sub',customer:'cus',start_date:currentStart,metadata:{},items:{has_more:false,data:[{price:{currency:'cad',recurring:{interval:'month'}}}]}})},
  customers:{retrieve:async()=>({id:'cus',balance:customerBalance})},
  invoicePayments:{list:async({status})=>({has_more:false,data:status==='paid'?[{status:'paid',amount_paid:paid,payment:{type:'payment_intent'}}]:processing?[{payment:{payment_intent:{status:'processing'}}}]:[]})},
  invoices:{list:async({subscription})=>subscription==='old'?{has_more:earlier.hasMore??false,data:earlier.invoices}:{has_more:false,data:invoices},retrieve:async id=>invoices.find(i=>i.id===id),
   del:async id=>{calls.push(['delete',id]);invoices.splice(invoices.findIndex(i=>i.id===id),1);return{id,deleted:true}},
   voidInvoice:async id=>{calls.push(['void',id]);const i=invoices.find(i=>i.id===id);i.status='void';return i},
   create:async(params,options)=>{if(params.subscription&&'pending_invoice_items_behavior' in params)throw Error('Incompatible Stripe invoice parameters');calls.push(['invoice',params,options]);const created={...invoice,id:'additional',metadata:params.metadata,status:'draft',total:0,amount_paid:0,amount_remaining:0,lines:{has_more:false,data:[]}};invoices.push(created);return created},
   finalizeInvoice:async(id,params,options)=>{calls.push(['finalize',params,options]);const i=invoices.find(i=>i.id===id);i.status='open';i.amount_remaining=i.total;return i}},
  invoiceItems:{list:async()=>({data:pendingItems?[{id:'pending'}]:[],has_more:false}),create:async(params,options)=>{calls.push(['item',params,options]);const i=invoices.find(i=>i.id===params.invoice);i.total=params.amount;i.lines.data=[{amount:params.amount,metadata:params.metadata,parent:{type:'invoice_item_details'},period:params.period}];return{id:'ii'}}},
  creditNotes:{list:async({invoice:id})=>({has_more:false,data:notes.filter(n=>n.invoice===id)}),preview:async params=>{calls.push(['credit-preview',params]);return{pre_payment_amount:paidBeforeCredit?0:params.amount,post_payment_amount:paidBeforeCredit?params.amount:0};},create:async(params,options)=>{if(['credit_amount','refund_amount','out_of_band_amount'].some(k=>params[k]===0))throw Error('Invalid zero Stripe parameter');if(creditError)throw Error('Stripe unavailable');calls.push(['credit',params,options]);const i=invoices.find(i=>i.id===params.invoice);i.amount_remaining-=params.amount;i.pre_payment_credit_notes_amount+=params.amount;if(!i.amount_remaining)i.status='paid';const note={id:'cn',invoice:i.id,status:'issued',amount:params.amount,post_payment_amount:0,metadata:params.metadata};notes.push(note);return note}},
 };
 const server=monthServer(stripe,{expire:async()=>{calls.push(['expire']);return'quote'},refund:{charge:{amount_refunded:refund?100:0,disputed:false}}});
 async function prepare(desiredCents){const snapshot=await server.previewMonthTuition(db,'class','child','2026-12');const change=monthTuition.monthTuitionChange(snapshot,desiredCents);return{id:'operation',kind:'tuition',target:'month',status:'processing',program_id:'class',student_profile_id:'child',actor_profile_id:'director',month:'2026-12',period_start:new Date(start*1000).toISOString(),period_end:new Date(end*1000).toISOString(),stripe_account_id:'acct',reason:'Tuition correction',tuition_change:change}}
 return{db,stripe,server,calls,writes,invoice,invoices,terms,prepare,records};
}
test('a paid prorated $20 month is topped up with one manually payable $80 invoice, not another subscription',async()=>{
 const h=harness(),op=await h.prepare(10000);await h.server.applyMonthTuitionChange(h.db,op);
 const create=h.calls.find(c=>c[0]==='invoice');assert.equal(create[1].collection_method,'send_invoice');assert.equal(create[1].auto_advance,false);assert.equal(create[1].subscription,'sub');assert.equal(create[2].stripeAccount,'acct');
 assert.match(create[1].description,/Child.*Quran.*December 2026/);
 const item=h.calls.find(c=>c[0]==='item');assert.equal(item[1].amount,8000);assert.equal(item[1].discountable,false);assert.deepEqual(structuredClone(item[1].period),{start,end});assert.equal(h.writes.at(-1).status,'applied');
 assert.equal(coverage.invoiceBillingCoverage(h.invoices[1]).complete,true);
});
test('an unpaid full month can be waived without refunding, charging a card or changing future tuition',async()=>{
 const h=harness({paid:0,total:10000,remaining:10000}),op=await h.prepare(0);await h.server.applyMonthTuitionChange(h.db,op);
 const credit=h.calls.find(c=>c[0]==='credit');assert.equal(credit[1].amount,10000);for(const field of ['credit_amount','refund_amount','out_of_band_amount'])assert.equal(field in credit[1],false);
 assert.equal(h.invoice.amount_remaining,0);assert.equal(h.invoice.status,'paid');assert.equal(h.calls.filter(c=>c[0]==='invoice').length,0);
});
test('a payment detected by the credit preview blocks reducing paid money and releases the processing lease',async()=>{
 const h=harness({paid:0,total:10000,remaining:10000,paidBeforeCredit:true}),op=await h.prepare(5000);
 await assert.rejects(h.server.applyMonthTuitionChange(h.db,op),/bill was paid or changed/);assert.equal(h.calls.some(c=>c[0]==='credit'),false);assert.equal(h.invoice.amount_remaining,10000);assert.equal(h.writes.at(-1).lease_until,null);
});
test('a failed provider request stays unfinished but can be rechecked or cancelled immediately',async()=>{
 const h=harness({paid:0,total:10000,remaining:10000,creditError:true}),op=await h.prepare(5000);
 await assert.rejects(h.server.applyMonthTuitionChange(h.db,op),/Stripe unavailable/);assert.deepEqual(structuredClone(h.writes.at(-1)),{lease_until:null});assert.equal(h.invoice.amount_remaining,10000);
});
test('pending charges block an additional tuition invoice before anything is created',async()=>{
 const h=harness({pendingItems:true}),op=await h.prepare(10000);
 await assert.rejects(h.server.applyMonthTuitionChange(h.db,op),/Pending invoice items/);
 assert.equal(h.calls.some(c=>c[0]==='invoice'||c[0]==='item'||c[0]==='finalize'),false);
});
test('partially paid months receive only the precise unpaid reduction',async()=>{
 const h=harness({paid:2000,total:10000,remaining:8000}),op=await h.prepare(5000);await h.server.applyMonthTuitionChange(h.db,op);assert.equal(h.invoice.amount_remaining,3000);assert.equal(h.invoice.amount_paid,2000);assert.equal(h.calls.find(c=>c[0]==='credit')[1].amount,5000);
});
test('an in-flight payment blocks a credit; refunded receipts block automatic tuition changes',async()=>{
 const h=harness({paid:0,total:10000,remaining:10000,processing:true}),op=await h.prepare(0);await assert.rejects(h.server.applyMonthTuitionChange(h.db,op),/payment may be processing/);assert.equal(h.calls.some(c=>c[0]==='credit'),false);
 await assert.rejects(harness({refund:true}).prepare(10000),/refunded or disputed/);
});
test('recovering a previously created invoice never creates a duplicate request, even after the API idempotency window',async()=>{
 const h=harness(),op=await h.prepare(10000);await h.server.applyMonthTuitionChange(h.db,op);await h.server.applyMonthTuitionChange(h.db,op);assert.equal(h.calls.filter(c=>c[0]==='invoice').length,1);assert.equal(h.calls.filter(c=>c[0]==='item').length,1);
});
test('recovering an issued credit never credits the same balance twice',async()=>{
 const h=harness({paid:0,total:10000,remaining:10000}),op=await h.prepare(0);await h.server.applyMonthTuitionChange(h.db,op);await h.server.applyMonthTuitionChange(h.db,op);assert.equal(h.calls.filter(c=>c[0]==='credit').length,1);
});
test('pending registration changes expire old checkout and preserve the recurring monthly price',async()=>{
 const h=harness({source:'registration',paid:0,total:0}),op=await h.prepare(0);await h.server.applyMonthTuitionChange(h.db,op);assert.equal(h.terms.opening_tuition.amountCents,0);assert.equal(h.terms.opening_tuition.settlement,'waiver');assert.equal(h.terms.amount_cents,10000);assert.ok(h.calls.find(c=>c[0]==='expire'));
});
test('an unfinished request can be cancelled safely while a received payment cannot be undone by cancellation',async()=>{
 const h=harness(),op=await h.prepare(10000);await h.server.applyMonthTuitionChange(h.db,op);await h.server.cancelMonthTuitionChange(h.db,op);assert.equal(h.calls.filter(c=>c[0]==='void').length,1);assert.equal(h.writes.at(-1).status,'cancelled');
 const paid=harness(),paidOp=await paid.prepare(10000);await paid.server.applyMonthTuitionChange(paid.db,paidOp);paid.invoices[1].amount_paid=8000;paid.invoices[1].amount_remaining=0;paid.invoices[1].status='paid';
 await assert.rejects(paid.server.cancelMonthTuitionChange(paid.db,paidOp),/payment was received/);assert.equal(paid.calls.some(c=>c[0]==='void'),false);
});

test('cancelling an abandoned reduction leaves the original bill, tuition agreement and subscription untouched',async()=>{
 const h=harness({paid:0,total:10000,remaining:10000}),op=await h.prepare(5000);
 const invoice=structuredClone(h.invoice),terms=structuredClone(h.terms);
 assert.equal(await h.server.cancelMonthTuitionChange(h.db,op,'admin'),'cancelled');
 assert.deepEqual(h.invoice,invoice);assert.deepEqual(h.terms,terms);
 assert.equal(h.calls.some(c=>['credit','invoice','item','void','delete','expire'].includes(c[0])),false);
 assert.equal(h.writes.at(-1).tuition_change.cancelledBy,'admin');
 assert.equal(h.writes.at(-1).status,'cancelled');
});

test('cancellation preserves a credit already issued before recording failed',async()=>{
 const h=harness({paid:0,total:10000,remaining:10000}),op=await h.prepare(5000);
 await h.server.applyMonthTuitionChange(h.db,op);
 assert.equal(await h.server.cancelMonthTuitionChange(h.db,op),'cancelled');
 assert.equal(h.invoice.amount_remaining,5000);assert.equal(h.invoice.pre_payment_credit_notes_amount,5000);
 assert.equal(h.calls.filter(c=>c[0]==='credit').length,1);
 assert.equal(h.calls.some(c=>['void','delete','invoice'].includes(c[0])),false);
});

test('a failed cancellation releases its lease but does not mark the change cancelled',async()=>{
 const h=harness(),op=await h.prepare(10000);
 h.stripe.invoices.list=async()=>{throw Error('Stripe temporarily unavailable')};
 await assert.rejects(h.server.cancelMonthTuitionChange(h.db,op),/temporarily unavailable/);
 assert.deepEqual(structuredClone(h.writes.at(-1)),{lease_until:null});
 assert.equal(h.writes.some(w=>w.status==='cancelled'),false);
});

const cancelledAttempt=()=>({subscription:{id:'old',status:'canceled',start_date:start,ended_at:start+3*86400,metadata:{program_id:'class',student_profile_id:'child'}},invoices:[{id:'void_old',status:'void',total:10000,amount_paid:0,amount_remaining:10000,pre_payment_credit_notes_amount:0,post_payment_credit_notes_amount:0}]});
test('a cancelled replacement with only void unpaid invoices does not block the real December tuition top-up',async()=>{
 const h=harness({paid:13984,total:13984,earlier:cancelledAttempt(),currentStart:start+10*86400});
 const op=await h.prepare(20000);assert.equal(op.tuition_change.paidCents,13984);
 await h.server.applyMonthTuitionChange(h.db,op);
 assert.equal(h.calls.find(c=>c[0]==='item')[1].amount,6016);
 assert.equal(h.calls.find(c=>c[0]==='invoice')[1].subscription,'sub');
 assert.equal(h.calls.some(c=>c[0]==='void'),false);
});
test('earlier subscriptions with payments, credits, unpaid debt, missing ownership or overlapping activity still block changes',async()=>{
 const cases=[
  old=>{old.invoices[0].status='paid';old.invoices[0].amount_paid=10000;old.invoices[0].amount_remaining=0},
  old=>{old.invoices[0].status='open'},
  old=>{old.invoices[0].status='uncollectible'},
  old=>{old.invoices[0].post_payment_credit_notes_amount=10000},
  old=>{old.subscription.metadata.student_profile_id='other'},
  old=>{old.subscription.status='active'},
  old=>{old.subscription.ended_at=start+20*86400},
 ];
 for(const modify of cases){const earlier=cancelledAttempt();modify(earlier);const h=harness({earlier,currentStart:start+10*86400});await assert.rejects(h.prepare(10000),/More than one subscription/);assert.equal(h.calls.some(c=>c[0]==='invoice'),false)}
 const earlier=cancelledAttempt();earlier.hasMore=true;await assert.rejects(harness({earlier,currentStart:start+10*86400}).prepare(10000),/billing history needs individual review/);
});
