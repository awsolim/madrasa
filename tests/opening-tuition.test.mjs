import test from 'node:test';
import assert from 'node:assert/strict';
import { opening, coverage, serverOpening, compile } from './helpers/opening-tuition.mjs';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import * as billingCheck from '../src/lib/finance/billing-check.ts';
import * as billingMonth from '../src/lib/finance/billing-month.ts';

const policy={month:'2026-12',amountCents:10000,settlement:'due'};
const plan=(date,p=policy,months=null)=>opening.openingTuitionPlan(p,10000,'America/Resolute',new Date(date),months);
test('already-attending students owe the exact first month even after the usual cutoff',()=>{
 assert.equal(plan('2026-12-28T18:00:00Z').totalCents,10000);
 assert.equal(plan('2027-01-10T18:00:00Z').totalCents,20000);
 assert.deepEqual(plan('2027-02-10T18:00:00Z').months.map(m=>m.month),['2026-12','2027-01','2027-02']);
 assert.equal(plan('2027-01-10T18:00:00Z',{...policy,amountCents:7500}).totalCents,17500);
});
test('waived and external first months never waive a later month or change the recurring price',()=>{
 for(const settlement of ['waiver','external']) {
  assert.equal(plan('2026-12-10T18:00:00Z',{...policy,settlement}).totalCents,0);
  assert.equal(plan('2027-01-10T18:00:00Z',{...policy,settlement}).totalCents,10000);
 }
});
test('month boundaries expire checkout and require a newly reviewed total',()=>{
 const boundary=billingMonth.billingMonthBounds('2027-01','America/Resolute').start*1000;
 const before=plan(boundary-3600000);
 assert.equal(before.currentMonth,'2026-12');assert.ok(before.expiresAt<boundary/1000);
 assert.throws(()=>plan(boundary-900000),/month is closing/);
 assert.equal(plan(boundary+60000).totalCents,20000);
 // Approval itself remains available before midnight; only Checkout is restricted.
 assert.equal(opening.openingTuitionPlan(policy,10000,'America/Resolute',new Date(boundary-900000),null,false).totalCents,10000);
});
test('fixed duration counts catch-up months and never quietly adds more months',()=>{
 assert.equal(plan('2027-01-10T18:00:00Z',policy,2).noFutureCharges,true);
 assert.equal(plan('2026-12-10T18:00:00Z',policy,2).noFutureCharges,false);
 assert.throws(()=>plan('2027-02-10T18:00:00Z',policy,2),/period has ended/);
 assert.equal(serverOpening().openingTuitionFixedEnd({opening_tuition:policy,billing_months:2,monthly_billing_timezone:'America/Resolute'}),Date.parse('2027-02-01T15:00:00Z')/1000);
});
test('completion verifies the exact saved quote, Stripe session, tuition metadata and collected total',()=>{
 const verify=serverOpening().verifyOpeningCheckout;
 const terms={opening_tuition:policy,stripe_checkout_session_id:'cs',opening_checkout_quote:{id:'quote',metadata:'approved-policy',totalCents:10000}};
 const session={id:'cs',metadata:{opening_quote_id:'quote',opening_tuition:'approved-policy'},amount_total:10000};
 assert.doesNotThrow(()=>verify(terms,session));
 for(const changed of [{...session,amount_total:9900},{...session,id:'another'},{...session,metadata:{...session.metadata,opening_quote_id:'old'}},{...session,metadata:{...session.metadata,opening_tuition:'changed'}}])assert.throws(()=>verify(terms,changed),/could not be verified/);
});
test('invalid prices, future dates and unbounded arrears cannot create checkout',()=>{
 for(const row of [{...policy,month:'2026-13'},{...policy,amountCents:0},{...policy,amountCents:1.1},{...policy,amountCents:1000001},{...policy,settlement:'paid'}]) assert.throws(()=>opening.parseOpeningTuition(row));
 assert.throws(()=>plan('2026-11-10T18:00:00Z'),/future/);
 assert.throws(()=>plan('2027-12-10T18:00:00Z'),/12 months/);
 assert.equal(opening.parseOpeningTuition({...policy,amountCents:0,settlement:'waiver'}).amountCents,0);
 const leap=plan('2028-02-10T18:00:00Z',{...policy,month:'2028-02'}).months[0];
 assert.equal((leap.end-leap.start)/86400,29);
});

function providerFixture(options={}) {
 const calls={claim:[],expire:[]};
 const stripe={checkout:{sessions:{retrieve:async()=>({id:'cs_existing',status:'open',url:'https://checkout.stripe.test/existing',...options.session}),expire:async id=>calls.expire.push(id)}}};
 const helper=serverOpening(stripe,'2026-12-10T18:00:00Z');
 const terms={id:'terms',student_profile_id:'student',opening_tuition:policy,amount_cents:10000,monthly_billing_timezone:'America/Resolute',billing_months:null,...options.terms};
 const program={id:'program',title:'Quran',stripe_product_id:'prod',schedule_timezone:'America/Resolute'};
 const db={from(table){return{select(){return this},eq(){return this},not(){return this},in(){return this},async limit(){return{data:options.history===table?[{id:'old'}]:[],error:options.error?{message:'timeout'}:null}}}},async rpc(name,args){calls.claim.push(args);return{data:args.p_quote,error:null}}};
 return{helper,db,terms,program,calls,run:expected=>helper.prepareOpeningCheckout(db,terms,program,'https://demo.madrasa.ca',undefined,expected)};
}
test('a stale parent preview cannot reserve a quote or contact Stripe',async()=>{
 const h=providerFixture();await assert.rejects(h.run({month:'2026-11',totalCents:0}),/Tuition changed/);assert.equal(h.calls.claim.length,0);assert.equal(h.calls.expire.length,0);
 await assert.rejects(h.run({month:'2026-12',totalCents:10000,agreementKey:'outdated-agreement'}),/Tuition changed/);assert.equal(h.calls.claim.length,0);
});
test('existing Madrasa billing and failed history reads require review instead of collecting tuition again',async()=>{
 for(const history of ['program_payments','program_payment_terms','program_subscriptions']) await assert.rejects(providerFixture({history}).run(),/previous Madrasa billing/);
 await assert.rejects(providerFixture({error:true}).run(),/Could not verify/);
 await assert.rejects(providerFixture({history:'program_cycle_adjustments'}).run(),/payment adjustment already exists/);
});
test('repeated checkout reuses the approved session; an expired session replaces its operation',async()=>{
 const first=providerFixture(),openingQuote=(await first.run()).quote;
 assert.equal(openingQuote.useTrial,true);assert.ok(openingQuote.renewalAt > openingQuote.expiresAt+48*3600);
 const reuse=providerFixture({terms:{opening_checkout_quote:openingQuote,stripe_checkout_session_id:'cs_existing'}});
 assert.equal((await reuse.run()).existingUrl,'https://checkout.stripe.test/existing');assert.equal(reuse.calls.claim.length,0);
 const expired=providerFixture({terms:{opening_checkout_quote:openingQuote,stripe_checkout_session_id:'cs_existing'},session:{status:'expired'}});
 assert.notEqual((await expired.run()).quote.id,openingQuote.id);assert.equal(expired.calls.claim[0].p_replace_existing,true);
 await assert.rejects(providerFixture({terms:{opening_checkout_quote:openingQuote,stripe_checkout_session_id:'cs_existing'},session:{status:'complete'}}).run(),/being confirmed/);
});

const checker={};
vm.runInNewContext(compile(await readFile(new URL('../src/lib/finance/check-stripe-billing.ts',import.meta.url),'utf8')),{exports:checker,Date,Map,Error,require:name=>{
 if(name.endsWith('/billing-check'))return billingCheck;if(name.endsWith('/billing-month'))return billingMonth;if(name.endsWith('/invoice-coverage'))return coverage;if(name.endsWith('/opening-tuition'))return opening;
 if(name.endsWith('/cycle-adjustment-server'))return{};if(name.endsWith('/supabase/service'))return{};if(name==='server-only')return{};throw Error(name);
}});
test('catch-up invoice evidence is allocated to tuition months without relabeling external money as Stripe cash',async()=>{
 const metadata={opening_tuition:opening.openingTuitionMetadata({...policy,settlement:'external'},10000,'America/Resolute','2027-01'),first_charge_at:'2027-02-01T15:00:00Z'};
 const invoice={id:'in_opening',billing_reason:'subscription_create',parent:{subscription_details:{metadata}},status:'paid',total:10000,amount_paid:10000,amount_remaining:0,currency:'cad',created:Date.parse('2027-01-10T18:00:00Z')/1000,status_transitions:{paid_at:Date.parse('2027-01-10T18:00:00Z')/1000},lines:{has_more:false,data:[{amount:10000,parent:{type:'invoice_item_details'}}]}};
 const sub={status:'trialing',metadata,start_date:invoice.created,trial_end:Date.parse('2027-02-01T15:00:00Z')/1000,billing_cycle_anchor:Date.parse('2027-02-01T15:00:00Z')/1000,items:{data:[{current_period_start:invoice.created,current_period_end:Date.parse('2027-02-01T15:00:00Z')/1000,price:{recurring:{interval:'month'}}}],has_more:false},lastResponse:{headers:{date:'Sun, 10 Jan 2027 18:00:00 GMT'}}};
 const stripe={subscriptions:{retrieve:async()=>sub},invoices:{list:async()=>({data:[invoice],has_more:false})}};
 const dec=await checker.checkStripeBilling(stripe,'sub',undefined,Date.now()+25000,{value:'2026-12',timeZone:'America/Resolute'},undefined,[]);
 const jan=await checker.checkStripeBilling(stripe,'sub',undefined,Date.now()+25000,{value:'2027-01',timeZone:'America/Resolute'},undefined,[]);
 assert.equal(dec.group,'current');assert.equal(dec.label,'Paid externally');assert.equal(jan.group,'current');assert.equal(jan.label,'Paid');
 assert.equal(coverage.invoiceBillingCoverage({...invoice,lines:{...invoice.lines,data:[]}}).complete,false);
 assert.equal(coverage.invoiceBillingCoverage({...invoice,lines:{...invoice.lines,has_more:true}}).complete,false);
});
test('a verified subscription with a waived or external first month does not need a fictional Stripe cash invoice',async()=>{
 for(const settlement of ['external','waiver']) {
  const metadata={opening_tuition:opening.openingTuitionMetadata({...policy,settlement},10000,'UTC','2026-12'),first_charge_at:'2027-01-01T09:00:00Z'};
  const sub={id:'sub',status:'active',metadata,start_date:Date.parse('2026-12-10T18:00:00Z')/1000,billing_cycle_anchor:Date.parse('2027-01-01T09:00:00Z')/1000,items:{has_more:false,data:[{current_period_start:Date.parse('2026-12-10T18:00:00Z')/1000,current_period_end:Date.parse('2027-01-01T09:00:00Z')/1000,price:{currency:'cad',recurring:{interval:'month'}}}]},lastResponse:{headers:{date:'Thu, 10 Dec 2026 18:00:00 GMT'}}};
  const checked=await checker.checkStripeBilling({subscriptions:{retrieve:async()=>sub},invoices:{list:async()=>({data:[],has_more:false})}},'sub',undefined,Date.now()+25000,{value:'2026-12',timeZone:'UTC'},undefined,[]);
  assert.equal(checked.group,'current');assert.equal(checked.label,settlement==='external'?'Paid externally':'Waived');
 }
});
