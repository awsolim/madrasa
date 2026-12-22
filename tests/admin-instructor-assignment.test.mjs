import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { assignmentPermissions, parseAssignmentPermissions } from '../src/lib/programs/instructor-assignment.ts';

const db = new PGlite();
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
const grant = (teacher = 2, actor = 1, program = 10, permissions = assignmentPermissions(true)) => db.query(
  'select admin_assign_class_instructor($1,$2,$3,$4::jsonb) as result', [id(program),id(teacher),id(actor),JSON.stringify(permissions)]);
before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table profiles(id uuid primary key, full_name text, email text, account_type text);
    create table mosque_memberships(id uuid default gen_random_uuid(), mosque_id uuid, profile_id uuid, role text, status text);
    create table programs(id uuid primary key, mosque_id uuid, title text, director_profile_id uuid, teacher_profile_id uuid, publication_status text, lifecycle_status text);
    create table program_teachers(id uuid primary key default gen_random_uuid(), program_id uuid, teacher_profile_id uuid, role text,
      can_view_student_records boolean, can_manage_enrollments boolean, can_view_applications boolean, can_decide_applications boolean,
      can_edit_class boolean, can_manage_finances boolean, can_announce boolean, can_send_direct_invitations boolean, unique(program_id,teacher_profile_id));
    create table program_instructor_events(id uuid primary key default gen_random_uuid(), program_id uuid, assignment_id uuid, teacher_profile_id uuid,
      event_type text, actor_profile_id uuid, actor_display_name text);
    create function has_mosque_role(m uuid, roles text[], actor uuid) returns boolean language sql as $$
      select exists(select 1 from mosque_memberships mm join profiles pr on pr.id=mm.profile_id where mm.mosque_id=m and mm.profile_id=actor and mm.status='active' and mm.role=any(roles) and pr.account_type=mm.role)$$;
    insert into profiles values ('${id(1)}','Admin','admin@example.test','admin'),('${id(2)}','Teacher','teacher@example.test','teacher'),
      ('${id(3)}','Other masjid','other@example.test','teacher'),('${id(4)}','Suspended','s@example.test','teacher'),('${id(5)}','Director','d@example.test','teacher'),
      ('${id(6)}','Parent','p@example.test','parent'),('${id(7)}','Second teacher','t@example.test','teacher');
    insert into mosque_memberships(mosque_id,profile_id,role,status) values
      ('${id(20)}','${id(1)}','admin','active'),('${id(20)}','${id(2)}','teacher','active'),('${id(21)}','${id(3)}','teacher','active'),
      ('${id(20)}','${id(4)}','teacher','suspended'),('${id(20)}','${id(5)}','teacher','active'),('${id(20)}','${id(6)}','teacher','active'),('${id(20)}','${id(7)}','teacher','active');
    insert into programs values('${id(10)}','${id(20)}','Weekend School','${id(5)}','${id(5)}','published','active'),
      ('${id(11)}','${id(21)}','Other masjid',null,null,'published','active'),('${id(12)}','${id(20)}','Archived',null,null,'archived','completed');`);
  await db.exec(await readFile(new URL('../supabase/migrations/20261221120000_admin_assign_class_instructor.sql',import.meta.url),'utf8'));
});
after(() => db.close());

test('permission payload cannot hide extra capabilities or omit flags', () => {
  assert.deepEqual(parseAssignmentPermissions(assignmentPermissions(true)),assignmentPermissions(true));
  for (const value of [null,[],{}, {...assignmentPermissions(true),role:'director'}, {...assignmentPermissions(true),can_announce:'true'}]) assert.throws(() => parseAssignmentPermissions(value));
  assert.throws(() => parseAssignmentPermissions({...assignmentPermissions(true),can_view_applications:false}), /viewing/);
});
test('admin assigns a full instructor without changing director or member permissions; duplicate cannot elevate or duplicate', async () => {
  const results = await Promise.allSettled([grant(),grant()]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length,1);
  const row = (await db.query('select * from program_teachers')).rows[0];
  assert.equal(row.role,'instructor');
  for (const key of Object.keys(assignmentPermissions(true))) assert.equal(row[key],true);
  assert.equal((await db.query('select director_profile_id from programs where id=$1',[id(10)])).rows[0].director_profile_id,id(5));
  const events = (await db.query('select * from program_instructor_events')).rows;
  assert.equal(events.length,1); assert.equal(events[0].actor_profile_id,id(1)); assert.equal(events[0].event_type,'joined');
  await assert.rejects(grant(2,1,10,assignmentPermissions(false)), /Already assigned/);
  assert.equal((await db.query('select can_manage_finances from program_teachers')).rows[0].can_manage_finances,true);
});
test('instructors, cross-masjid admins, suspended/non-teacher targets, directors and closed classes are blocked', async () => {
  await assert.rejects(grant(7,2), /Only a masjid admin/);
  await assert.rejects(grant(3,1,11), /Only a masjid admin/);
  for(const target of [3,4,6]) await assert.rejects(grant(target), /active teacher account/);
  await assert.rejects(grant(5), /Already assigned/);
  await assert.rejects(grant(7,1,12), /closed/);
  await assert.rejects(grant(7,1,10,{}), /Invalid instructor permissions/);
  await assert.rejects(grant(7,1,10,{...assignmentPermissions(true),can_view_applications:false}), /requires viewing/);
});
test('a failure recording the event rolls back the grant', async () => {
  await db.exec(`create function block_assignment_event() returns trigger language plpgsql as $$begin raise exception 'Event blocked';end$$;
    create trigger test_event_failure before insert on program_instructor_events for each row execute function block_assignment_event();`);
  await assert.rejects(grant(7), /Event blocked/);
  assert.equal((await db.query('select count(*)::int as n from program_teachers where teacher_profile_id=$1',[id(7)])).rows[0].n,0);
});
test('browser roles cannot impersonate an admin via the RPC', async () => {
  for(const role of ['anon','authenticated']) assert.equal((await db.query(`select has_function_privilege('${role}','admin_assign_class_instructor(uuid,uuid,uuid,jsonb)','execute') as ok`)).rows[0].ok,false);
  assert.equal((await db.query("select has_function_privilege('service_role','admin_assign_class_instructor(uuid,uuid,uuid,jsonb)','execute') as ok")).rows[0].ok,true);
});
