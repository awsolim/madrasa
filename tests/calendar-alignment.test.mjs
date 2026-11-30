import test from 'node:test';
import assert from 'node:assert/strict';
import {calendarAlignmentPlan} from '../scripts/lib/calendar-alignment.mjs';
function subscription(end='2026-12-13T03:58:31Z',amount=10000){return {status:'active',collection_method:'charge_automatically',items:{has_more:false,data:[{quantity:1,current_period_start:Date.parse('2026-11-13T03:58:31Z')/1000,current_period_end:Date.parse(end)/1000,price:{id:'price',product:'product',currency:'cad',unit_amount:amount,recurring:{interval:'month',interval_count:1}}}]}};}
test('paid coverage is preserved and the bridge is explicitly dated before restoring full price',()=>{
  const sub=subscription(),plan=calendarAlignmentPlan(sub,10000,'America/Resolute');
  assert.equal(plan.bridgeCents,6277);
  assert.equal(plan.phases[0].end_date,sub.items.data[0].current_period_end);
  assert.equal(plan.phases[1].items[0].price_data.unit_amount,0);
  assert.equal(plan.phases[1].add_invoice_items[0].price_data.unit_amount,6277);
  assert.equal(plan.phases[1].add_invoice_items[0].period.end.timestamp,plan.anchor);
  assert.equal(plan.phases[2].items[0].price,'price');
  assert.equal(new Date(plan.anchor*1000).toISOString(),'2027-01-01T15:00:00.000Z');
  assert.ok(plan.phases.every(p=>p.proration_behavior==='none'));
});
test('the late-month signup waiver is not applied to an existing subscription bridge',()=>{
  const plan=calendarAlignmentPlan(subscription('2026-12-29T21:03:12Z',6000),6000,'America/Resolute');
  assert.equal(plan.bridgeCents,532);
});
test('price mismatch, annual billing, existing schedules and advanced settings stop the operation',()=>{
  assert.throws(()=>calendarAlignmentPlan(subscription(),6000,'UTC'),/price does not match/);
  for(const change of [{schedule:'existing'},{pause_collection:{}},{discounts:['coupon']},{cancel_at_period_end:true}])assert.throws(()=>calendarAlignmentPlan({...subscription(),...change},10000,'UTC'));
  const annual=subscription();annual.items.data[0].price.recurring.interval='year';
  assert.throws(()=>calendarAlignmentPlan(annual,10000,'UTC'),/monthly/);
});
test('already aligned subscriptions do not get a bridge',()=>{
  assert.equal(calendarAlignmentPlan(subscription('2026-12-01T15:00:00Z'),10000,'America/Resolute'),null);
});
