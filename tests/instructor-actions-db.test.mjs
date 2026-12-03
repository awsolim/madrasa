import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const db=new PGlite();const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
before(async()=>{
  await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
    create table profiles(id uuid primary key,full_name text,account_type text);
    insert into profiles values('${id(1)}','Director','teacher'),('${id(2)}','Instructor','teacher'),('${id(3)}','Other instructor','teacher');
    create table programs(id uuid primary key,mosque_id uuid,director_profile_id uuid,teacher_profile_id uuid);
    insert into programs values('${id(10)}','${id(20)}','${id(1)}','${id(1)}');
    create table program_teachers(id uuid primary key,program_id uuid,teacher_profile_id uuid,role text,invite_code text,
      can_manage_finances boolean default false,can_decide_applications boolean default false,can_view_applications boolean default false);
    create table program_instructor_events(id uuid default gen_random_uuid() primary key,program_id uuid,assignment_id uuid,teacher_profile_id uuid references profiles(id),event_type text check(event_type in ('joined','resigned')),created_at timestamptz default now());
    create function can_manage_program(uuid,uuid) returns boolean language sql as $$select $2='${id(1)}'::uuid$$;
    create function has_verified_teacher_membership(uuid,uuid) returns boolean language sql as $$select true$$;
  `);
  const legacy=await readFile(new URL('../supabase/migrations/20260714145000_program_instructor_events.sql',import.meta.url),'utf8');
  await db.exec(legacy.slice(legacy.indexOf('drop function if exists public.claim_program_instructor_code'),legacy.indexOf('create or replace function public.resign_program_instructor')));
  await db.exec(await readFile(new URL('../supabase/migrations/20261202060234_instructor_departure_audit.sql',import.meta.url),'utf8'));
});
after(()=>db.close());
const remove=async(assignment,expected=id(2),actor=id(1))=>(await db.query('select remove_program_instructor($1,$2,$3,$4) as removed',[id(10),id(assignment),actor,expected])).rows[0].removed;
test('confirmed removal records the director once and atomically deletes the correct assignment',async()=>{
  await db.query("insert into program_teachers(id,program_id,teacher_profile_id,role) values($1,$2,$3,'instructor')",[id(100),id(10),id(2)]);
  await assert.rejects(remove(100,id(2),id(3)),/management access/);
  const results=await Promise.all([remove(100),remove(100)]);assert.equal(results.filter(Boolean).length,1);
  const events=(await db.query('select * from program_instructor_events where assignment_id=$1',[id(100)])).rows;
  assert.equal(events.length,1);assert.equal(events[0].departure_kind,'removed');assert.equal(events[0].actor_profile_id,id(1));assert.equal(events[0].actor_display_name,'Director');
});
test('a code claimed after its revocation dialog opened is not deleted',async()=>{
  await db.query("insert into program_teachers(id,program_id,teacher_profile_id,role) values($1,$2,$3,'instructor')",[id(101),id(10),id(2)]);
  await assert.rejects(remove(101,null),/changed/);
  assert.equal((await db.query('select count(*)::int as n from program_teachers where id=$1',[id(101)])).rows[0].n,1);
});
test('self-resignation records the instructor as actor, with a distinct departure kind',async()=>{
  await db.query("select set_config('test.uid',$1,false)",[id(2)]);
  await db.query('select resign_program_instructor($1)',[id(10)]);
  const event=(await db.query('select * from program_instructor_events where assignment_id=$1',[id(101)])).rows[0];
  assert.equal(event.departure_kind,'resigned');assert.equal(event.actor_profile_id,id(2));
});
test('failed deletion rolls back the history insertion',async()=>{
  await db.exec(`insert into program_teachers(id,program_id,teacher_profile_id,role) values('${id(102)}','${id(10)}','${id(2)}','instructor');
    create function fail_deletion() returns trigger language plpgsql as $$begin if old.id='${id(102)}'::uuid then raise exception 'Deletion blocked';end if;return old;end$$;
    create trigger test_delete_failure before delete on program_teachers for each row execute function fail_deletion();`);
  await assert.rejects(remove(102),/Deletion blocked/);
  assert.equal((await db.query('select count(*)::int as n from program_instructor_events where assignment_id=$1',[id(102)])).rows[0].n,0);
});
test('claiming a single-use invitation preserves its configured permissions',async()=>{
  await db.query("insert into program_teachers values($1,$2,null,'instructor','TESTCODE',true,true,true)",[id(103),id(10)]);
  await db.query("select set_config('test.uid',$1,false)",[id(3)]);
  await db.query("select claim_program_instructor_code('TESTCODE')");
  const row=(await db.query('select * from program_teachers where id=$1',[id(103)])).rows[0];
  assert.equal(row.teacher_profile_id,id(3));assert.equal(row.can_manage_finances,true);assert.equal(row.can_decide_applications,true);
  await assert.rejects(db.query("select claim_program_instructor_code('TESTCODE')"),/already used/);
});
test('browser roles cannot call the server-only removal RPC',async()=>{
  for(const role of ['anon','authenticated'])assert.equal((await db.query(`select has_function_privilege('${role}','remove_program_instructor(uuid,uuid,uuid,uuid)','execute') as ok`)).rows[0].ok,false);
});
