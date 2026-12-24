import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const db=new PGlite();const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
const uid=async n=>db.query("select set_config('test.uid',$1,false)",[n?id(n):'']);
before(async()=>{
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
    grant usage on schema auth to authenticated;
    create table mosques(id uuid primary key,slug text);create table profiles(id uuid primary key,full_name text);
    create table memberships(mosque_id uuid,user_id uuid,role text);
    create function has_mosque_role(m uuid,roles text[]) returns boolean language sql stable as $$select exists(select 1 from memberships where mosque_id=m and user_id=auth.uid() and role=any(roles))$$;
    create table programs(id uuid primary key,mosque_id uuid,title text);
    create table enrollment_requests(id uuid primary key,program_id uuid,student_profile_id uuid,status text,requested_at timestamptz,reviewed_at timestamptz,admission_completed_at timestamptz);
    create table withdrawal_requests(id uuid primary key,program_id uuid,student_profile_id uuid,status text,requested_at timestamptz,reviewed_at timestamptz);
    create table program_instructor_events(id uuid primary key,program_id uuid,teacher_profile_id uuid,event_type text,created_at timestamptz);
    create table program_subscriptions(program_id uuid,student_profile_id uuid,stripe_subscription_id text,status text);
    create table program_finance_audit_events(id uuid primary key,program_id uuid,student_profile_id uuid,event_type text,summary text,metadata jsonb,created_at timestamptz);
    insert into mosques values('${id(10)}','demo'),('${id(11)}','other');
    insert into profiles values('${id(1)}','Admin'),('${id(2)}','Teacher'),('${id(3)}','Other admin'),('${id(4)}','Student'),('${id(5)}','Second admin');
    insert into memberships values('${id(10)}','${id(1)}','admin'),('${id(10)}','${id(2)}','teacher'),('${id(11)}','${id(3)}','admin'),('${id(10)}','${id(5)}','admin');
    insert into programs values('${id(20)}','${id(10)}','Quran class'),('${id(21)}','${id(11)}','Private other class');
    insert into enrollment_requests values('${id(30)}','${id(20)}','${id(4)}','pending',now(),null,null),('${id(31)}','${id(20)}','${id(4)}','approved',now(),now(),null),('${id(32)}','${id(20)}','${id(4)}','approved',now(),now(),now()),('${id(33)}','${id(21)}','${id(4)}','pending',now(),null,null);
    insert into withdrawal_requests values('${id(40)}','${id(20)}','${id(4)}','pending',now(),null);
    insert into program_instructor_events values('${id(50)}','${id(20)}','${id(2)}','resigned',now());
    insert into program_subscriptions values('${id(20)}','${id(4)}','sub_demo','past_due');
    insert into program_finance_audit_events values('${id(60)}','${id(20)}','${id(4)}','payment_failed','Failure', '{"stripeSubscriptionId":"sub_demo","stripeInvoiceId":"in_due"}',now());
  `);
  await db.exec(await readFile(new URL('../supabase/migrations/20260719120000_teacher_notification_state.sql',import.meta.url),'utf8'));
  await db.exec('grant select on all tables in schema public to authenticated;grant insert,update on teacher_notification_state to authenticated;');
  const migration=await readFile(new URL('../supabase/migrations/20261203032106_admin_notification_center.sql',import.meta.url),'utf8');
  await db.exec(migration);await db.exec(migration);
  const controls=await readFile(new URL('../supabase/migrations/20261203060441_admin_notification_read_controls.sql',import.meta.url),'utf8');
  await db.exec(controls);await db.exec(controls);
  await db.exec(`create role service_role;
    alter table programs add column director_profile_id uuid,add column teacher_profile_id uuid,add column schedule_timezone text default 'UTC',add column is_active boolean default true;
    create table program_teachers(program_id uuid,teacher_profile_id uuid,role text);
    create table enrollments(id uuid primary key,status text);
    create table program_track_switch_requests(id uuid primary key,program_id uuid,enrollment_id uuid,student_profile_id uuid,status text,change_details jsonb,effective_at timestamptz,decided_at timestamptz,requested_at timestamptz default now());
    create function get_teacher_inbox_snapshot(text,uuid default null) returns jsonb language sql as $$select '{"trackSwitchRows":[]}'::jsonb$$;
    create function get_notification_counts_before_schedule_changes(text,text) returns jsonb language sql as $$select jsonb_build_object('requestCount',3+(select count(*) from program_track_switch_requests c where c.change_details is not null and not exists(select 1 from teacher_notification_state s where s.user_id=auth.uid() and s.seen_at is not null and s.notification_key='track-switch:'||c.id||':'||c.status||':'||(to_jsonb(c.requested_at)#>>'{}'))),'actionRequired',false)$$;
    create function get_notification_counts(text,text) returns jsonb language sql as $$select get_notification_counts_before_schedule_changes($1,$2)$$;
    grant select on all tables in schema public to authenticated;
    grant select,update on all tables in schema public to service_role;
  `);
  const responses=await readFile(new URL('../supabase/migrations/20261224053857_schedule_response_notifications.sql',import.meta.url),'utf8');
  await db.exec(responses);await db.exec(responses);
  await uid(1);
});
after(()=>db.close());
const feed=async(filter='attention',cursor=null,limit=30)=>(await db.query('select get_admin_notification_feed($1,$2,$3,$4,$5) as feed',['demo',filter,cursor?.createdAt??null,cursor?.key??null,limit])).rows[0].feed;
const counts=async()=>(await db.query("select get_admin_notification_counts('demo') as counts")).rows[0].counts;
test('only this masjid admin can read the feed, including through invoker-rights helpers',async()=>{
  for(const user of [null,2,3]){await uid(user);await assert.rejects(feed(),/access required|Sign in/);}
  await uid(1);assert.equal((await db.query("select prosecdef from pg_proc where proname='admin_notification_items'")).rows[0].prosecdef,false);
  const result=await feed();assert.equal(result.items.length,4);assert.ok(result.items.every(i=>i.classTitle==='Quran class'));
  assert.ok(result.items.some(i=>i.message==='Awaiting enrollment'));assert.ok(result.items.some(i=>i.kind==='payment'));assert.ok(result.items.every(i=>i.needsAction));
});
test('read markers clear unread badges without resolving pending work, and remain private per admin',async()=>{
  const original=await counts(),first=(await feed()).items[0];
  await db.query('insert into teacher_notification_state(user_id,notification_key,seen_at) values($1,$2,now())',[id(1),first.key]);
  const after=await counts();assert.equal(after.unreadCount,original.unreadCount-1);assert.equal(after.attentionCount,original.attentionCount);
  assert.equal((await feed()).items.find(i=>i.key===first.key).unread,false);
  await uid(5);assert.equal((await counts()).unreadCount,original.unreadCount);await uid(1);
});
test('completed enrollment leaves attention and generates its own unread activity key',async()=>{
  const previous=(await feed()).items.find(i=>i.requestId===id(31));
  await db.query('update enrollment_requests set admission_completed_at=now() where id=$1',[id(31)]);
  assert.equal((await feed()).items.some(i=>i.requestId===id(31)),false);
  const completed=(await feed('recent')).items.find(i=>i.requestId===id(31));assert.equal(completed.message,'Enrollment completed');assert.notEqual(completed.key,previous.key);assert.equal(completed.unread,true);
});
test('a settled failed invoice remains in history but no longer needs attention; zero invoices are not cash receipts',async()=>{
  await db.query("insert into program_finance_audit_events values($1,$2,$3,'invoice_paid','No-charge invoice settled','{\"stripeSubscriptionId\":\"sub_demo\",\"stripeInvoiceId\":\"in_due\",\"amountPaidCents\":0}',now())",[id(61),id(20),id(4)]);
  assert.equal((await feed()).items.some(i=>i.kind==='payment'),false);
  const recent=await feed('recent');assert.ok(recent.items.some(i=>i.key==='admin:finance:'+id(60)));assert.equal(recent.items.some(i=>i.key==='admin:finance:'+id(61)),false);
});
test('stable cursor pagination handles equal timestamps without duplicates or missing items',async()=>{
  const all=(await feed('recent')).items;const seen=[];let cursor=null;
  do{const page=await feed('recent',cursor,1);seen.push(...page.items.map(i=>i.key));cursor=page.hasMore?page.nextCursor:null;}while(cursor);
  assert.deepEqual(seen,all.map(i=>i.key));assert.equal(new Set(seen).size,seen.length);
});
test('old unresolved work remains visible; old completed history expires from the feed',async()=>{
  await db.query("insert into enrollment_requests values($1,$2,$3,'pending',now()-interval '100 days',null,null),($4,$2,$3,'approved',now()-interval '100 days',now()-interval '100 days',now()-interval '100 days')",[id(70),id(20),id(4),id(71)]);
  assert.ok((await feed()).items.some(i=>i.requestId===id(70)));assert.equal((await feed('recent')).items.some(i=>i.requestId===id(71)),false);
});
test('legacy instructor departures remain explicitly uncertain and every destination is an admin route',async()=>{
  const page=await feed('recent');assert.ok(page.items.some(i=>i.message==='Instructor left or was removed'));assert.ok(page.items.every(i=>i.destination.startsWith('/admin/programs/')));
});
test('anonymous execute is revoked and invalid pagination/filter inputs are rejected',async()=>{
  assert.equal((await db.query("select has_function_privilege('anon','get_admin_notification_counts(text)','execute') as ok")).rows[0].ok,false);
  await assert.rejects(feed('invalid'),/Invalid feed/);await assert.rejects(feed('recent',null,1000),/Invalid feed/);
  await assert.rejects(feed('recent',null,null),/Invalid feed/);
});
test('authenticated invoker access honors the existing per-account read-state RLS',async()=>{
  await db.exec('set role authenticated');
  try{
    await uid(5);assert.equal((await db.query('select count(*)::int as n from teacher_notification_state')).rows[0].n,0);
    assert.ok((await counts()).unreadCount > 0);
    await uid(2);await assert.rejects(feed(),/access required/);
  }finally{await db.exec('reset role');await uid(1);}
});
test('view unread totals explain the badge; mark all read clears unpaginated history without resolving work or touching other admins',async()=>{
  await uid(5);const otherBefore=await counts();await uid(1);
  const before=await counts();assert.equal(before.unreadCount,before.attentionUnreadCount+before.recentUnreadCount);
  const attentionBefore=(await feed()).items.map(i=>i.key);
  await db.exec('set role authenticated');
  try {
    const marked=(await db.query("select mark_admin_notifications_read('demo') as n")).rows[0].n;
    assert.equal(marked,before.unreadCount);
    const after=await counts();assert.equal(after.unreadCount,0);assert.equal(after.attentionCount,before.attentionCount);
    assert.deepEqual((await feed()).items.map(i=>i.key),attentionBefore);
    assert.equal((await db.query("select mark_admin_notifications_read('demo') as n")).rows[0].n,0);
    await uid(5);assert.equal((await counts()).unreadCount,otherBefore.unreadCount);
    await uid(2);await assert.rejects(db.query("select mark_admin_notifications_read('demo')"),/access required/);
    await uid(3);await assert.rejects(db.query("select mark_admin_notifications_read('demo')"),/access required/);
  } finally {await db.exec('reset role');await uid(1);}
  assert.equal((await db.query("select has_function_privilege('anon','mark_admin_notifications_read(text)','execute') as ok")).rows[0].ok,false);
});

test('schedule responses notify only the correct leadership, distinguish outcomes and remain actionable after reading',async()=>{
  await uid(1);
  await db.query('update programs set director_profile_id=$1 where id=$2',[id(2),id(20)]);
  await db.query("insert into enrollments values($1,'active'),($2,'active'),($3,'active')",[id(80),id(81),id(82)]);
  const details={studentName:'Child',attendanceOnAcceptance:true,priceChanged:true,amountCents:10000,timeZone:'UTC'};
  for(const [n,enrollment,status,extra] of [[90,80,'declined',{}],[91,81,'scheduled',{attendanceAppliedAt:'2026-12-23T20:00:00Z'}],[92,82,'processing',{error:'Provider unavailable'}]]) {
    await db.query("insert into program_track_switch_requests(id,program_id,enrollment_id,student_profile_id,status,change_details,effective_at,decided_at) values($1,$2,$3,$4,$5,$6,'2027-01-01T00:00:00Z',now())",[id(n),id(20),id(enrollment),id(4),status,JSON.stringify({...details,...extra})]);
  }
  const attention=(await feed()).items.filter(i=>i.kind==='schedule');
  assert.equal(attention.length,2);assert.ok(attention.some(i=>/won’t continue/.test(i.title)));
  const decline=attention.find(i=>i.requestId===id(90));assert.match(decline.message,/Enrollment and billing are still active/);
  assert.match(decline.destination,/^\/admin\/programs\/.*studentId=/);assert.match(decline.destination,/scheduleResponse=declined/);
  assert.ok(attention.some(i=>i.destination.includes('scheduleChangeId=')&&i.destination.includes('scheduleResponse=review')));
  await db.query('insert into teacher_notification_state(user_id,notification_key,seen_at,dismissed_at) values($1,$2,now(),now())',[id(1),decline.key]);
  assert.ok((await feed()).items.some(i=>i.key===decline.key));
  const switched=(await feed('recent')).items.find(i=>i.requestId===id(91));
  assert.match(switched.title,/has switched to both days/);assert.match(switched.message,/\$100.00 on January 1, 2027/);
  assert.equal((await feed()).items.some(i=>i.requestId===id(91)),false);
  await uid(2);
  const teacher=(await db.query("select get_teacher_inbox_snapshot('demo') as snapshot")).rows[0].snapshot;
  assert.equal(teacher.scheduleResponseItems.length,3);assert.ok(teacher.scheduleResponseItems.every(i=>i.destination.startsWith('/teacher/classes/')));
  const counts=(await db.query("select get_notification_counts('demo','teacher') as counts")).rows[0].counts;
  assert.equal(counts.requestCount,6);assert.equal(counts.actionRequired,true);
  for(const actor of [null,3,4]) {await uid(actor);assert.equal((await db.query("select count(*)::int n from schedule_response_items('demo')")).rows[0].n,0);}
  await uid(1);
});

test('withdrawal or a later completed switch resolves decline attention without deleting history',async()=>{
  await db.query("update enrollments set status='withdrawn' where id=$1",[id(80)]);
  assert.equal((await feed()).items.some(i=>i.requestId===id(90)),false);
  assert.match((await feed('recent')).items.find(i=>i.requestId===id(90)).message,/resolved/);
  await db.query("update enrollments set status='active' where id=$1",[id(80)]);
  await db.query("insert into program_track_switch_requests(id,program_id,enrollment_id,student_profile_id,status,change_details,effective_at,decided_at) select $1,program_id,enrollment_id,student_profile_id,'applied',change_details||jsonb_build_object('attendanceAppliedAt',(now()+interval '1 second')::text),effective_at,now() from program_track_switch_requests where id=$2",[id(93),id(90)]);
  assert.equal((await feed()).items.some(i=>i.requestId===id(90)),false);
});

test('service-only receipt queue is idempotent, requeues a changed outcome, and never changes enrollment or family delivery',async()=>{
  for(const fn of ['schedule_response_delivery_queue()','mark_schedule_response_notified(uuid,text)','claim_schedule_response(uuid,text)','record_schedule_response_delivery(uuid,text,uuid)']) {
    for(const role of ['anon','authenticated']) assert.equal((await db.query('select has_function_privilege($1,$2,\'execute\') as ok',[role,fn])).rows[0].ok,false);
  }
  const queue=async()=>(await db.query('select schedule_response_delivery_queue() as q')).rows[0].q;
  assert.equal((await queue()).length,2);
  const item=(await queue()).find(i=>i.change.id===id(91));assert.ok(item);
  const claim=async()=>(await db.query('select claim_schedule_response($1,$2) ok',[id(91),item.key])).rows[0].ok;
  assert.equal(await claim(),true);assert.equal(await claim(),false);
  assert.equal((await queue()).some(i=>i.change.id===id(91)),false);
  assert.equal((await db.query('select record_schedule_response_delivery($1,$2,$3) ok',[id(91),item.key,id(1)])).rows[0].ok,true);
  const ack=async(key)=>(await db.query('select mark_schedule_response_notified($1,$2) as ok',[id(91),key])).rows[0].ok;
  assert.equal(await ack('wrong'),false);assert.equal(await ack(item.key),true);assert.equal(await ack(item.key),false);
  await db.query("update program_track_switch_requests set status='applied' where id=$1",[id(91)]);
  assert.equal((await queue()).some(i=>i.change.id===id(91)),false);
  await db.query("update program_track_switch_requests set status='review' where id=$1",[id(91)]);
  assert.ok((await queue()).some(i=>i.change.id===id(91)&&i.outcome==='review'));
  assert.equal((await db.query('select status from enrollments where id=$1',[id(81)])).rows[0].status,'active');
});

test('browser clients cannot forge delivery markers, while default legacy request fields remain compatible',async()=>{
  await db.exec('grant insert,update on program_track_switch_requests to authenticated;set role authenticated');
  try {
    await assert.rejects(db.query("insert into program_track_switch_requests(id,staff_response_lease_until) values($1,now()+interval '1 year')",[id(94)]),/managed by the server/);
    await assert.rejects(db.query("insert into program_track_switch_requests(id,staff_response_deliveries) values($1,'{\"forged\":true}')",[id(94)]),/managed by the server/);
    await assert.rejects(db.query("update program_track_switch_requests set staff_response_notified_key='forged' where id=$1",[id(91)]),/managed by the server/);
    await db.query("insert into program_track_switch_requests(id,status) values($1,'pending')",[id(94)]);
  } finally {await db.exec('reset role');}
});
