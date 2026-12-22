import test from 'node:test';
import assert from 'node:assert/strict';
import { coverage } from './helpers/opening-tuition.mjs';
const {invoiceBillingCoverage}=coverage;
import { checkSubscriptionBillingMonth } from '../src/lib/finance/billing-month.ts';

const start=Date.parse('2026-12-13T03:58:31Z')/1000,end=Date.parse('2027-01-01T15:00:00Z')/1000;
const bridge={parent:{subscription_details:{metadata:{calendar_alignment:'v1',calendar_alignment_phase:'bridge',calendar_alignment_bridge_start:String(start),calendar_alignment_bridge_end:String(end)}}},lines:{has_more:false,data:[
  {amount:0,parent:{type:'subscription_item_details'},period:{start,end:start+31*86400}},
  {amount:6277,parent:{type:'invoice_item_details'},period:{start,end}},
]}};
test('the verified October correction has October coverage, not the one-time item creation instant',()=>{
 const invoice={billing_reason:'manual',total:5000,metadata:{billing_correction_key:'assiddiq_october_2026_calendar_month',program_id:'class',student_profile_id:'child'},parent:{subscription_details:{metadata:{program_id:'class',student_profile_id:'child'}}},lines:{has_more:false,data:[{amount:5000,parent:{type:'invoice_item_details'},period:{start:1791604902,end:1791604902}}]}};
 const result=invoiceBillingCoverage(invoice,'America/Resolute');
 assert.equal(result.complete,true);assert.equal(new Date(result.periods[0].start*1000).toISOString(),'2026-10-01T05:00:00.000Z');
 assert.equal(new Date(result.periods[0].end*1000).toISOString(),'2026-11-01T05:00:00.000Z');
 for(const change of [i=>i.lines.has_more=true,i=>i.total=10000,i=>i.parent.subscription_details.metadata.student_profile_id='other',i=>i.billing_reason='subscription_cycle']){const copy=structuredClone(invoice);change(copy);assert.equal(invoiceBillingCoverage(copy).complete,false);}
 const unknown=structuredClone(invoice);delete unknown.metadata.billing_correction_key;assert.equal(invoiceBillingCoverage(unknown).periods.length,0);
});
test('bridge coverage stops January 1, not at the zero-price monthly placeholder period',()=>{
  assert.deepEqual(invoiceBillingCoverage(bridge),{periods:[{start,end}],complete:true});
});
test('the live subscription display and next billing use January 1 during the alignment bridge',()=>{
 const subscription={schedule:'schedule',metadata:bridge.parent.subscription_details.metadata,items:{has_more:false,data:[{current_period_start:start,current_period_end:start+31*86400,price:{unit_amount:0,recurring:{interval:'month'}}}]}};
 assert.deepEqual(structuredClone(coverage.subscriptionBillingPeriod(subscription)),{start,end});
 for(const change of [s=>{s.schedule=null},s=>{s.metadata.calendar_alignment_bridge_start=String(start+1)},s=>{s.metadata.calendar_alignment_bridge_end='NaN'},s=>{s.items.data[0].price.unit_amount=10000},s=>{s.items.has_more=true}]){
  const copy=structuredClone(subscription);change(copy);assert.deepEqual(structuredClone(coverage.subscriptionBillingPeriod(copy)),{start,end:start+31*86400});
 }
});
test('normal monthly, annual and no-charge recurring invoice periods are retained',()=>{
  for(const amount of [0,10000,100000]){
    const period={start,end:start+(amount===100000?365:31)*86400};
    assert.deepEqual(invoiceBillingCoverage({lines:{data:[{amount,parent:{type:'subscription_item_details'},period}],has_more:false}}),{periods:[period],complete:true});
  }
});
test('missing bridge lines, invalid dates and truncated line lists cannot prove settled coverage',()=>{
  assert.equal(invoiceBillingCoverage({...bridge,lines:{...bridge.lines,data:bridge.lines.data.slice(0,1)}}).complete,false);
  assert.equal(invoiceBillingCoverage({...bridge,lines:{...bridge.lines,has_more:true}}).complete,false);
  const invalid=structuredClone(bridge);invalid.parent.subscription_details.metadata.calendar_alignment_bridge_end='invalid';
  assert.equal(invoiceBillingCoverage(invalid).complete,false);
});

test('full early-month charge proves paid tuition through next first, not free trial coverage', () => {
  const start = Date.parse('2026-12-02T18:00:00Z') / 1000, end = Date.parse('2027-01-01T15:00:00Z') / 1000;
  const invoice = { billing_reason: 'subscription_create', parent: { subscription_details: { metadata: {
    opening_period_full: 'true', opening_period_start: String(start), opening_period_end: String(end), opening_period_amount_cents: '10000',
  } } }, lines: { has_more: false, data: [
    { amount: 0, parent: { type: 'subscription_item_details' }, period: { start, end } },
    { amount: 10000, parent: { type: 'invoice_item_details' }, period: { start, end: start } },
  ] } };
  const coverage = invoiceBillingCoverage(invoice);
  assert.deepEqual(coverage, { periods: [{ start, end }], complete: true });
  const evidence = { id: 'in_opening', status: 'paid', amountRemaining: 0, amountPaid: 10000, currency: 'cad', dueAt: start, paidAt: start, periodStart: start, periodEnd: end, periods: coverage.periods };
  const sub = { status: 'trialing', paused: false, cancelAtPeriodEnd: false, periodStart: start, periodEnd: end, firstChargeAt: end, startedAt: start, freeUntil: null };
  assert.equal(checkSubscriptionBillingMonth(sub, [evidence], true, start + 86400, '2026-12', 'America/Resolute').label, 'Paid');
  assert.equal(checkSubscriptionBillingMonth(sub, [{ ...evidence, status: 'open', amountRemaining: 10000, amountPaid: 0 }], true, start + 86400, '2026-12', 'America/Resolute').group, 'attention');
  assert.equal(checkSubscriptionBillingMonth(sub, [], true, start + 86400, '2026-12', 'America/Resolute').group, 'review');
  assert.equal(invoiceBillingCoverage({ ...invoice, lines: { ...invoice.lines, data: invoice.lines.data.slice(0, 1) } }).complete, false);
  const renewal = { ...invoice, billing_reason: 'subscription_cycle', lines: { has_more: false, data: [{ amount: 10000, parent: { type: 'subscription_item_details' }, period: { start: end, end: end + 31 * 86400 } }] } };
  assert.deepEqual(invoiceBillingCoverage(renewal).periods, renewal.lines.data.map(line => line.period));
});
