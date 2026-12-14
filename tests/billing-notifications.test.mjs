import test from 'node:test';import assert from 'node:assert/strict';
import {currentBillingFailures} from '../src/lib/notifications/billing.ts';
import {adminNotificationDestination} from '../src/lib/notifications/admin.ts';
const event=(id,invoice,kind,at)=>({id,program_id:'class',student_profile_id:'child',metadata:{stripeInvoiceId:invoice},event_type:kind,created_at:at});
test('repeated failed attempts make one inbox item, and a subsequent payment resolves only its own bill',()=>{
 const events=[event('1','a','payment_failed','2026-12-01'),event('2','a','payment_failed','2026-12-03'),event('3','b','payment_failed','2026-12-04'),event('4','a','invoice_paid','2026-12-05')];
 assert.deepEqual(currentBillingFailures(events).map(e=>e.id),['3']);
 assert.deepEqual(currentBillingFailures(events.slice(0,3)).map(e=>e.id),['3','2']);
});
test('admin payment notifications preserve student selection and carry their scoped event into bill history',()=>{
 const id='00000000-0000-0000-0000-000000000001';
 const item={kind:'payment',studentId:'child',key:'admin:finance:'+id,destination:'/admin/programs/class/finances?studentId=child'};
 assert.equal(adminNotificationDestination(item),item.destination+'&financeEventId='+id);
 assert.equal(adminNotificationDestination({...item,kind:'application'}),item.destination);
});
