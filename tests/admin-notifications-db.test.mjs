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
