import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fixture,asUser,actors,id} from './helpers/read-access-fixture.mjs';
let db;
const migration=await readFile(new URL('../supabase/migrations/20261206210321_parent_self_registration_visibility.sql',import.meta.url),'utf8');
before(async()=>{
 db=await fixture();
 await db.exec(migration);
 await db.query(`insert into profiles(id,full_name,account_type) values($1,'Second Child','student')`,[id(16)]);
 await db.query(`insert into parent_child_links(id,mosque_id,parent_profile_id,child_profile_id) values($1,$2,$3,$4)`,[id(402),id(100),actors.parent,id(16)]);
 await db.query(`update enrollment_requests set status='approved',requested_at=now(),reviewed_at=now() where id=$1`,[id(602)]);
 await db.query(`insert into enrollment_requests(id,mosque_id,program_id,student_profile_id,parent_profile_id,status,requested_at,reviewed_at) values
 ($1,$2,$3,$4,null,'approved',now(),now()),($5,$2,$3,$6,$4,'approved',now(),now())`,[id(604),id(100),id(101),actors.parent,id(605),id(16)]);
 await db.query(`insert into program_subscriptions(id,mosque_id,program_id,student_profile_id,status) values($1,$2,$3,$4,'checkout_started')`,[id(701),id(100),id(101),actors.parent]);
 await db.query(`insert into enrollments(id,program_id,student_profile_id,status,created_at) values($1,$2,$3,'active','2026-11-01')`,[id(504),id(101),actors.parent]);
 await db.query(`insert into program_student_notes(id,mosque_id,program_id,student_profile_id,recipient_profile_id,author_profile_id,message,created_at) values($1,$2,$3,$4,$4,$5,'Self class note',now())`,[id(801),id(100),id(101),actors.parent,actors.director]);
});
test('a parent enrolled themselves receives their own class notes as well as child messages',async()=>{
 await asUser(db,actors.parent,async()=>{
  const inbox=await snapshot('get_student_inbox_snapshot');assert.ok(inbox.enrollments.some(e=>e.student_profile_id===actors.parent));
  assert.ok(inbox.notes.some(n=>n.message==='Self class note'));assert.equal((await counts()).noteCount,1);
 });
});
after(async()=>{await db?.close();});
const snapshot=async name=>(await db.query(`select public.${name}('masjid-100') as data`)).rows[0].data;
const counts=async()=>(await db.query(`select get_notification_counts('masjid-100','student') as data`)).rows[0].data;
test('parent applications and Inbox include self plus both children, with the self checkout context',async()=>{
 await asUser(db,actors.parent,async()=>{
  for(const name of ['get_applicant_applications_snapshot','get_student_inbox_snapshot']){
   const result=await snapshot(name);
   assert.deepEqual(result.requests.map(r=>r.student_profile_id).sort(),[actors.parent,actors.child,id(16)].sort(),name);
   assert.ok((result.subscriptions??result.requestSubscriptions).some(r=>r.student_profile_id===actors.parent));
  }
  const badge=await counts();assert.equal(badge.actionRequired,true);assert.equal(badge.requestCount,3);
 });
});
test('reading or an old dismissal does not clear action needed; completion or cancellation does',async()=>{
 await asUser(db,actors.parent,async()=>{
  // Fixture writes are privileged; notification state uses the actual family actor.
  await db.exec('reset role');
  await db.query(`insert into teacher_notification_state(user_id,notification_key,seen_at,dismissed_at)
   select $1,id::text||':'||status||':'||(to_jsonb(reviewed_at)#>>'{}'),now(),now() from enrollment_requests where id=any($2::uuid[])`,[actors.parent,[id(602),id(604),id(605)]]);
  await db.query(`update enrollment_requests set student_dismissed_at=now() where id=any($1::uuid[])`,[[id(602),id(604),id(605)]]);
  await db.exec('set local role authenticated');
  assert.equal((await counts()).actionRequired,true);assert.equal((await counts()).requestCount,3);
  assert.equal((await snapshot('get_student_inbox_snapshot')).requests.length,3);
  await db.exec('reset role');
  await db.query(`update enrollment_requests set admission_completed_at=now() where id=any($1::uuid[])`,[[id(602),id(604)]]);
  await db.query(`update enrollment_requests set status='cancelled' where id=$1`,[id(605)]);
  await db.exec('set local role authenticated');
  assert.equal((await counts()).actionRequired,false);assert.equal((await counts()).requestCount,0);
 });
});
test('removing a child link removes their request from both snapshots and badge without affecting self',async()=>{
 await asUser(db,actors.parent,async()=>{
  await db.exec('reset role');await db.query('delete from parent_child_links where child_profile_id=$1',[id(16)]);await db.exec('set local role authenticated');
  for(const name of ['get_applicant_applications_snapshot','get_student_inbox_snapshot'])assert.equal((await snapshot(name)).requests.some(r=>r.student_profile_id===id(16)),false);
  assert.equal((await counts()).requestCount,2);
 });
});
test('a parent with no child links still sees and receives alerts for their own registration',async()=>{
 await asUser(db,actors.parent,async()=>{
  await db.exec('reset role');await db.query('delete from parent_child_links where parent_profile_id=$1',[actors.parent]);await db.exec('set local role authenticated');
  for(const name of ['get_applicant_applications_snapshot','get_student_inbox_snapshot'])assert.deepEqual((await snapshot(name)).requests.map(r=>r.student_profile_id),[actors.parent]);
  const badge=await counts();assert.equal(badge.requestCount,1);assert.equal(badge.actionRequired,true);assert.equal(badge.noteCount,1);
 });
});
test('student and other-tenant access remain isolated; anonymous callers cannot invoke family snapshots',async()=>{
 await asUser(db,actors.student,async()=>{
  assert.deepEqual((await snapshot('get_applicant_applications_snapshot')).requests.map(r=>r.student_profile_id),[actors.student]);
  assert.equal((await counts()).actionRequired,false);
 });
 await asUser(db,actors.parent,async()=>{
  const result=(await db.query(`select get_applicant_applications_snapshot('masjid-200') as data`)).rows[0].data;
  assert.equal(result.requests.length,0);
 });
 await assert.rejects(asUser(db,null,()=>snapshot('get_applicant_applications_snapshot')),/permission denied/);
});
