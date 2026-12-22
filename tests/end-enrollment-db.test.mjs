import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fixture,actors,id,asUser} from './helpers/read-access-fixture.mjs';
let db;
const args=[id(101),actors.child,actors.director,id(502),'sub_child',id(9801),id(9801),['sub_child'],[],'Enrollment ended. Existing balances remain due.'];
before(async()=>{
 db=await fixture();
 await db.exec('create role service_role bypassrls;grant usage on schema public,auth to service_role;alter table program_subscriptions add column if not exists ended_at timestamptz;alter table program_payment_terms add column if not exists opening_checkout_quote jsonb;create table if not exists program_cycle_adjustments(program_id uuid,student_profile_id uuid,status text);grant all on all tables in schema public to service_role;');
 await db.exec(await readFile(new URL('../supabase/migrations/20261213064832_end_enrollment_atomically.sql',import.meta.url),'utf8'));
 await db.exec(`alter table program_cycle_adjustments add column target text,add column period_start timestamptz,add column lease_until timestamptz;
 alter table program_track_switch_requests add column if not exists change_details jsonb,add column if not exists decided_by uuid,add column if not exists decided_at timestamptz,add column if not exists notifications_sent_at timestamptz;
 grant all on program_track_switch_requests to service_role;`);
 await db.exec(await readFile(new URL('../supabase/migrations/20261222020058_consistent_enrollment_departure.sql',import.meta.url),'utf8'));
 await db.query("insert into program_payment_terms(id,program_id,student_profile_id,stripe_subscription_id,status,payment_type,amount_cents) values($1,$2,$3,'sub_child','active','monthly',10000)",[id(9801),id(101),actors.child]);
 await db.query("insert into program_subscriptions(id,program_id,student_profile_id,stripe_subscription_id,payment_terms_id,status,payment_type,amount_cents) values($1,$2,$3,'sub_child',$4,'active','monthly',10000)",[id(9901),id(101),actors.child,id(9801)]);
 await db.query('update enrollment_requests set payment_terms_id=$1 where id=$2',[id(9801),id(602)]);
 await db.query("insert into program_payments(id,program_id,student_profile_id,amount_cents,currency,paid_at) values($1,$2,$3,10000,'cad',now())",[id(9950),id(101),actors.child]);
});
after(async()=>db?.close());
async function finish(values=args,apply=true){await db.exec('set role service_role');try{return(await db.query('select finish_student_enrollment($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) done',[...values,apply])).rows[0].done}finally{await db.exec('reset role')}}
test('only service routes with enrollment authority may finalize',async()=>{
 const denied=[...args];denied[2]=actors.finance;await assert.rejects(finish(denied),/Enrollment access required/);
 await assert.rejects(asUser(db,actors.parent,()=>db.query('select finish_student_enrollment($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true)',args)),/permission denied/);
});
test('dry-run does not change enrollment, and stale or unchecked subscriptions cannot finalize',async()=>{
 assert.equal(await finish(args,false),false);
 assert.equal((await db.query('select status from enrollments where id=$1',[id(502)])).rows[0].status,'active');
 const stale=[...args];stale[4]='different';await assert.rejects(finish(stale),/payment arrangement changed/);
 const unverified=[...args];unverified[7]=[];await assert.rejects(finish(unverified),/not checked/);
 await db.query("insert into program_cycle_adjustments(program_id,student_profile_id,status) values($1,$2,'processing')",[id(101),actors.child]);await assert.rejects(finish(),/pending payment adjustment/);await db.query('delete from program_cycle_adjustments');
 await db.query("update program_payment_terms set status='checkout_pending',stripe_checkout_session_id='new_checkout' where id=$1",[id(9801)]);await assert.rejects(finish(),/Checkout changed/);await db.query("update program_payment_terms set status='active',stripe_checkout_session_id=null where id=$1",[id(9801)]);
});
test('started schedule changes block departure; unaccepted requests and unused future waivers wait for confirmation',async()=>{
 await db.query("insert into program_track_switch_requests(program_id,student_profile_id,status) values($1,$2,'processing')",[id(101),actors.child]);
 await assert.rejects(finish(args,false),/schedule change has started/);
 await db.exec("update program_track_switch_requests set status='awaiting_acceptance'");
 await db.query("insert into program_cycle_adjustments(program_id,student_profile_id,status,target,period_start) values($1,$2,'scheduled','next',now()+interval '10 days')",[id(101),actors.child]);
 assert.equal(await finish(args,false),false);
 assert.equal((await db.query('select status from program_track_switch_requests')).rows[0].status,'awaiting_acceptance');
 assert.equal((await db.query('select status from program_cycle_adjustments')).rows[0].status,'scheduled');
});
test('a scheduled adjustment with unknown coverage cannot be silently cancelled',async()=>{
 await db.query("insert into program_cycle_adjustments(program_id,student_profile_id,status) values($1,$2,'scheduled')",[id(101),actors.child]);
 await assert.rejects(finish(args,false),/pending payment adjustment/);
 await db.exec('delete from program_cycle_adjustments where target is null');
});
test('a failed audit write rolls back all enrollment and terms changes',async()=>{
 await db.exec("create function fail_test_audit() returns trigger language plpgsql as $$ begin raise exception 'audit unavailable';end $$;create trigger fail_test_audit before insert on program_finance_audit_events for each row execute function fail_test_audit();");
 await assert.rejects(finish(),/audit unavailable/);
 assert.equal((await db.query('select status from enrollments where id=$1',[id(502)])).rows[0].status,'active');
 assert.equal((await db.query('select status from program_payment_terms where id=$1',[id(9801)])).rows[0].status,'active');
 await db.exec('drop trigger fail_test_audit on program_finance_audit_events;');
});
test('completion ends the enrollment and future terms atomically, preserves cash history and is idempotent',async()=>{
 assert.equal(await finish(),true);assert.equal(await finish(),true);
 assert.equal((await db.query('select status from program_track_switch_requests')).rows[0].status,'cancelled');
 assert.equal((await db.query('select status from program_cycle_adjustments')).rows[0].status,'cancelled');
 assert.equal((await db.query('select status from enrollments where id=$1',[id(502)])).rows[0].status,'withdrawn');
 assert.equal((await db.query('select status from program_payment_terms where id=$1',[id(9801)])).rows[0].status,'ended');
 const sub=(await db.query('select status,ended_at from program_subscriptions where id=$1',[id(9901)])).rows[0];assert.equal(sub.status,'canceled');assert.ok(sub.ended_at);
 assert.equal((await db.query('select amount_cents from program_payments where id=$1',[id(9950)])).rows[0].amount_cents,10000);
 assert.equal((await db.query("select count(*)::int n from program_finance_audit_events where event_type='student_removed' and student_profile_id=$1",[actors.child])).rows[0].n,1);
});
test('summary excludes a former student from future projections even if an old subscription row is still active',async()=>{
 await db.query("update program_subscriptions set status='active' where id=$1",[id(9901)]);
 await db.query("insert into program_subscriptions(id,program_id,student_profile_id,status,payment_type,amount_cents,stripe_subscription_id) values($1,$2,$3,'active','monthly',12500,'sub_student')",[id(9902),id(101),actors.student]);
 await db.query("select set_config('test.user',$1,false)",[actors.director]);
 const result=(await db.query('select get_program_finance_overview($1) data',[id(101)])).rows[0].data;
 assert.equal(result.projectedMonthlyCents,12500);assert.equal(result.activePaidSubscriptions,1);assert.equal(result.totalCollectedCents,10000);
});
