import test from 'node:test';
import assert from 'node:assert/strict';
import { invoiceBillingCoverage } from '../src/lib/finance/invoice-coverage.ts';

const start=Date.parse('2026-12-13T03:58:31Z')/1000,end=Date.parse('2027-01-01T15:00:00Z')/1000;
const bridge={parent:{subscription_details:{metadata:{calendar_alignment:'v1',calendar_alignment_phase:'bridge',calendar_alignment_bridge_start:String(start),calendar_alignment_bridge_end:String(end)}}},lines:{has_more:false,data:[
  {amount:0,parent:{type:'subscription_item_details'},period:{start,end:start+31*86400}},
  {amount:6277,parent:{type:'invoice_item_details'},period:{start,end}},
]}};
test('bridge coverage stops January 1, not at the zero-price monthly placeholder period',()=>{
  assert.deepEqual(invoiceBillingCoverage(bridge),{periods:[{start,end}],complete:true});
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
