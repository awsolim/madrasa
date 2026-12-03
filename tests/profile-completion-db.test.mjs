import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const db=new PGlite();
const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
before(async()=>{
  await db.exec(`create role anon;create role authenticated;create role service_role;
    create schema auth;create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
    create table profiles(id uuid primary key,account_type text,full_name text,phone_number text,gender text,date_of_birth date,updated_at timestamptz default now());
    create table mosques(id uuid primary key,slug text);insert into mosques values('${id(100)}','assiddiq');
    create table mosque_memberships(id uuid default gen_random_uuid() primary key,mosque_id uuid,profile_id uuid,role text,status text,teacher_approval_status text,unique(mosque_id,profile_id));
    create table enrollment_requests(id uuid default gen_random_uuid() primary key,student_profile_id uuid,parent_profile_id uuid,status text,requested_at timestamptz default now(),admission_completed_at timestamptz,review_note text);
    insert into profiles(id,account_type,full_name,phone_number,gender,date_of_birth) values
      ('${id(1)}',null,'Incomplete Google account',null,null,null),
      ('${id(2)}','parent','Parent','+17805551234','female','1980-01-01'),
      ('${id(3)}','child','Child',null,null,null),
      ('${id(4)}','student','Adult','+17805551235','male','1990-01-01'),
      ('${id(5)}','teacher','Verified teacher','+17805551236',null,null),
      ('${id(6)}','parent','Suspended parent','+17805551237','female','1980-01-01');
    insert into mosque_memberships(mosque_id,profile_id,role,status,teacher_approval_status) values
      ('${id(100)}','${id(5)}','teacher','active','verified'),('${id(100)}','${id(6)}','parent','suspended',null);
    insert into enrollment_requests(id,student_profile_id,status) values('${id(201)}','${id(1)}','approved');`);
  const legacy=await readFile(new URL('../supabase/migrations/20260714125500_enforce_signup_profile_rules.sql',import.meta.url),'utf8');
  await db.exec(legacy.slice(0,legacy.indexOf('create or replace function public.handle_new_user_profile')));
  await db.exec(await readFile(new URL('../supabase/migrations/20261201210452_require_family_profile_completion.sql',import.meta.url),'utf8'));
});
after(()=>db.close());
async function complete(user,type,phone='+17805551234') {
  await db.query("select set_config('test.uid',$1,false)",[id(user)]);
  return db.query('select complete_oauth_profile($1,$2,$3,$4,$5,$6)',[type,'Updated name',phone,type==='teacher'?'':'male',type==='teacher'?null:'1980-01-01','assiddiq']);
}
test('unfinished Google accounts cannot submit directly; complete parents can apply for children without child phones',async()=>{
  await assert.rejects(db.query("insert into enrollment_requests(student_profile_id,status) values($1,'pending')",[id(1)]),/Finish your profile/);
  await db.query("insert into enrollment_requests(student_profile_id,parent_profile_id,status) values($1,$2,'pending')",[id(3),id(2)]);
  await db.query("insert into enrollment_requests(student_profile_id,status) values($1,'pending')",[id(4)]);
  await assert.rejects(db.query("insert into enrollment_requests(student_profile_id,parent_profile_id,status) values($1,$2,'pending')",[id(3),id(4)]),/parent account/);
});
test('legacy roster records can be reviewed and completed, but reapplication requires missing details',async()=>{
  await db.query("update enrollment_requests set review_note='Staff note',admission_completed_at=now() where id=$1",[id(201)]);
  await assert.rejects(db.query("update enrollment_requests set status='pending',requested_at=now() where id=$1",[id(201)]),/Finish your profile/);
  assert.equal((await db.query('select status from enrollment_requests where id=$1',[id(201)])).rows[0].status,'approved');
});
test('completion rejects a missing phone, fills an unfinished account and adds membership without changing enrollment',async()=>{
  await assert.rejects(complete(1,'student',''),/valid phone/);
  await complete(1,'student');
  assert.equal((await db.query('select is_complete_enrollment_profile($1) as ok',[id(1)])).rows[0].ok,true);
  assert.equal((await db.query('select role from mosque_memberships where profile_id=$1',[id(1)])).rows[0].role,'student');
  assert.equal((await db.query('select status from enrollment_requests where id=$1',[id(201)])).rows[0].status,'approved');
});
test('finishing details cannot change roles, reset verified teachers or reactivate suspended membership',async()=>{
  await assert.rejects(complete(2,'teacher'),/account type cannot be changed/);
  await complete(5,'teacher');
  await complete(6,'parent');
  assert.equal((await db.query('select teacher_approval_status from mosque_memberships where profile_id=$1',[id(5)])).rows[0].teacher_approval_status,'verified');
  assert.equal((await db.query('select status from mosque_memberships where profile_id=$1',[id(6)])).rows[0].status,'suspended');
});
test('anonymous callers cannot finish profiles and private checks are not exposed to browser roles',async()=>{
  await db.exec("select set_config('test.uid','',false)");
  await assert.rejects(db.query("select complete_oauth_profile('student','Name','+17805551234','male','1980-01-01','assiddiq')"),/Not authenticated/);
  for(const role of ['anon','authenticated'])assert.equal((await db.query(`select has_function_privilege('${role}','is_complete_enrollment_profile(uuid)','execute') as ok`)).rows[0].ok,false);
});
