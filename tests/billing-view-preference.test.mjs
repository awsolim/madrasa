import test from 'node:test';
import assert from 'node:assert/strict';
import {readBillingView,saveBillingView,billingViewKey} from '../src/lib/finance/billing-view-preference.ts';
test('Simple list is the first-use default and each account remembers its last choice',()=>{
 const values=new Map();const storage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
 assert.equal(readBillingView('admin',storage),'simple');assert.equal(saveBillingView('admin','detailed',storage),true);
 assert.equal(readBillingView('admin',storage),'detailed');assert.equal(readBillingView('teacher',storage),'simple');
 saveBillingView('teacher','detailed',storage);saveBillingView('admin','simple',storage);
 assert.equal(readBillingView('admin',storage),'simple');assert.equal(readBillingView('teacher',storage),'detailed');
 assert.equal(values.get(billingViewKey('admin')),'simple');
});
test('missing, invalid and inaccessible browser storage never block billing',()=>{
 assert.equal(readBillingView(undefined),'simple');assert.equal(saveBillingView(undefined,'detailed'),false);
 assert.equal(readBillingView('admin',{getItem:()=> 'invalid'}),'simple');
 assert.equal(readBillingView('admin',{getItem:()=>{throw Error('Blocked')}}),'simple');
 assert.equal(saveBillingView('admin','detailed',{setItem:()=>{throw Error('Full')}}),false);
});
