import test,{before,after,beforeEach,afterEach} from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import {fixture,actors,id} from './helpers/read-access-fixture.mjs';
let db;
before(async()=>{
 db=await fixture();
 await db.exec(`create role service_role bypassrls;grant usage on schema public,auth to service_role;grant all on all tables in schema public to service_role;create or replace function auth.role() returns text language sql stable as $$select coalesce(nullif(current_setting('test.role',true),''),current_user::text)$$;select set_config('test.role','service_role',false);`);
 for(const file of ['20260928140000_atomic_paid_enrollment_completion.sql','20261203015123_single_cycle_payment_adjustments.sql','20261211025101_registration_opening_tuition.sql','20261218200000_return_invitations.sql'])await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
 await db.exec(`update programs set is_paid=true,is_ongoing=true,monthly_billing_anchor='first_of_month',schedule_timezone='UTC' where id='${id(101)}';update enrollments set status='withdrawn',created_at='2026-01-01' where id='${id(502)}';update enrollment_requests set status='cancelled',admission_completed_at='2026-06-01',payment_terms_id='${id(9700)}' where id='${id(602)}';
 insert into program_payment_terms(id,mosque_id,program_id,student_profile_id,enrollment_request_id,status,payment_type,amount_cents,stripe_subscription_id) values('${id(9700)}','${id(100)}','${id(101)}','${actors.child}','${id(602)}','ended','monthly',10000,'sub_old');`);
});after(async()=>db?.close());beforeEach(async()=>{await db.exec('begin;set local role service_role;');});afterEach(async()=>{await db.exec('rollback');});
const terms=(extra={})=>({mosque_id:id(100),program_id:id(101),student_profile_id:actors.child,parent_profile_id:actors.parent,enrollment_request_id:id(602),approved_by:actors.admin,payment_type:'monthly',amount_cents:10000,currency:'cad',status:'payment_required',monthly_billing_anchor:'first_of_month',monthly_billing_timezone:'UTC',opening_tuition:{month:'2026-12',amountCents:10000,settlement:'due'},return_context:{priorTermsIds:[id(9700)],priorSubscriptionIds:['sub_old'],month:'2026-12',coverage:[]},...extra});
async function invite(extra={},expected=id(9700),operation=id(9701)){return(await db.query('select invite_student_back($1,$2,$3,$4,$5) data',[terms(extra),expected,id(502),operation,[]])).rows[0].data;}
test('inviting creates a new approved agreement, preserves historical billing and keeps the student inactive',async()=>{
 const t=await invite();assert.equal(t.returning_enrollment_id,id(502));assert.equal(t.id,id(9701));
 const e=(await db.query('select status,created_at from enrollments where id=$1',[id(502)])).rows[0];assert.equal(e.status,'withdrawn');
 const r=(await db.query('select status,payment_terms_id,admission_completed_at from enrollment_requests where id=$1',[id(602)])).rows[0];assert.equal(r.status,'approved');assert.equal(r.admission_completed_at,null);assert.equal(r.payment_terms_id,t.id);
 assert.equal((await db.query('select stripe_subscription_id,status from program_payment_terms where id=$1',[id(9700)])).rows[0].stripe_subscription_id,'sub_old');
 assert.equal((await db.query("select metadata->'previousApplication'->>'admission_completed_at' stamp from program_finance_audit_events where event_type='return_invited'")).rows[0].stamp,'2026-06-01T00:00:00+00:00');
});
test('the same operation is idempotent and cannot make competing invitations',async()=>{
 const first=await invite();assert.equal((await invite()).id,first.id);
 await assert.rejects(invite({},first.id,id(9702)),/already pending/);
});
test('a pending application from the returning family can be approved by the same invitation flow',async()=>{
 await db.query("update enrollment_requests set status='pending',admission_completed_at=null,payment_terms_id=null where id=$1",[id(602)]);
 assert.equal((await invite({},null)).status,'payment_required');
});
test('active enrollment, changed history and live billing cannot be overwritten',async()=>{
 await db.query('update programs set is_paid=false where id=$1',[id(101)]);
 await db.query("update enrollments set status='active' where id=$1",[id(502)]);
 await assert.rejects(invite(),/inactive enrollment/);
});
test('a stale agreement cannot confirm a free return; current family confirmation restores enrollment',async()=>{
 const t=await invite({payment_type:'waived',amount_cents:0,opening_tuition:null,status:'pending_confirmation'});
 const result=await db.query('select finalize_return_no_payment($1,$2) data',[id(602),t.id]);assert.equal(result.rows[0].data.enrollmentId,id(502));
 const e=(await db.query('select status,created_at from enrollments where id=$1',[id(502)])).rows[0];assert.equal(e.status,'active');assert.equal(new Date(e.created_at).toISOString(),'2026-01-01T00:00:00.000Z');
 assert.equal((await db.query("select count(*)::integer n from program_finance_audit_events where event_type='student_returned'")).rows[0].n,1);
 await db.query('select finalize_return_no_payment($1,$2)',[id(602),t.id]);assert.equal((await db.query("select count(*)::integer n from program_finance_audit_events where event_type='student_returned'")).rows[0].n,1);
});
test('an old paid checkout cannot activate the newer return agreement',async()=>{
 await invite();await assert.rejects(db.query('select finalize_paid_program_enrollment($1)',[{enrollmentRequestId:id(602),paymentTermsId:id(9700),stripeCheckoutSessionId:'old_paid'}]),/earlier registration agreement/);
});
test('free confirmation requires the currently reviewed invitation ID',async()=>{
 await invite({payment_type:'waived',amount_cents:0,opening_tuition:null,status:'pending_confirmation'});await assert.rejects(db.query('select finalize_return_no_payment($1,$2)',[id(602),id(9700)]),/Return terms changed/);
});
test('privileged return operations cannot be called by a family browser role',async()=>{
 await db.exec('set local role authenticated');await assert.rejects(invite(),/permission denied/);
});
test('an actor without enrollment and application authority cannot invite a student',async()=>{
 await assert.rejects(invite({approved_by:actors.finance}),/access required/);
});
test('verified paid completion reuses the roster and preserves the ended agreement',async()=>{
 const t=await invite();
 await db.query("insert into program_subscriptions(id,program_id,student_profile_id,payment_terms_id,stripe_subscription_id,status) values($1,$2,$3,$4,'sub_old','canceled')",[id(9800),id(101),actors.child,id(9700)]);
 await db.query("update program_payment_terms set stripe_checkout_session_id='checkout_new',status='checkout_pending' where id=$1",[t.id]);
 const payload={enrollmentRequestId:id(602),programId:id(101),mosqueId:id(100),studentProfileId:actors.child,parentProfileId:actors.parent,paymentTermsId:t.id,stripeCheckoutSessionId:'checkout_new',stripeSubscriptionId:'sub_new',stripeCustomerId:'customer_new',status:'active',isRecurring:true,paymentType:'monthly',amountCents:10000,currency:'cad',currentPeriodStart:'2026-12-18T00:00:00Z',currentPeriodEnd:'2027-01-01T00:00:00Z'};
 const result=(await db.query('select finalize_paid_program_enrollment($1) data',[payload])).rows[0].data;
 assert.equal(result.enrollmentId,id(502));assert.equal(result.subscriptionId,id(9800));
 assert.equal((await db.query('select stripe_subscription_id from program_subscriptions where id=$1',[id(9800)])).rows[0].stripe_subscription_id,'sub_new');
 assert.equal((await db.query('select stripe_subscription_id,status from program_payment_terms where id=$1',[id(9700)])).rows[0].stripe_subscription_id,'sub_old');
 assert.equal((await db.query("select count(*)::integer n from program_finance_audit_events where event_type='student_returned'")).rows[0].n,1);
});
test('a removed parent link prevents confirmation without activating the child',async()=>{
 const t=await invite({payment_type:'waived',amount_cents:0,opening_tuition:null,status:'pending_confirmation'});
 await db.query('delete from parent_child_links where child_profile_id=$1',[actors.child]);
 await assert.rejects(db.query('select finalize_return_no_payment($1,$2)',[id(602),t.id]),/parent link changed/);
});
test('stale billing history cannot be replaced by a return agreement',async()=>{
 await assert.rejects(invite({return_context:{priorTermsIds:[]}}),/Billing history changed/);
});
test('an existing live local subscription blocks the invitation',async()=>{
 await db.query("insert into program_subscriptions(id,program_id,student_profile_id,status,stripe_subscription_id) values($1,$2,$3,'active','still_live')",[id(9800),id(101),actors.child]);
 await assert.rejects(invite(),/Previous billing must be fully ended/);
});
