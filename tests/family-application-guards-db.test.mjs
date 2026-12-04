import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

const db=new PGlite();
const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
let sequence=100;
before(async()=>{
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
    create function can_decide_program_applications(uuid) returns boolean language sql stable as $$select auth.uid()='${id(9)}'::uuid$$;
    create function can_manage_program(uuid) returns boolean language sql stable as $$select auth.uid()='${id(9)}'::uuid$$;
    create table programs(id uuid primary key,mosque_id uuid);
    create table parent_child_links(parent_profile_id uuid,child_profile_id uuid,mosque_id uuid);
    create function is_parent_of_child(uuid,uuid,uuid) returns boolean language sql stable as $$select exists(select 1 from parent_child_links where child_profile_id=$1 and parent_profile_id=$2 and mosque_id=$3)$$;
    create table enrollments(program_id uuid,student_profile_id uuid,status text);
    create table enrollment_requests(
      id uuid default gen_random_uuid() primary key,mosque_id uuid,program_id uuid,student_profile_id uuid,parent_profile_id uuid,
      status text default 'pending',requested_at timestamptz default now(),reviewed_by uuid,reviewed_at timestamptz,
      review_note text,student_dismissed_at timestamptz,program_track_id uuid,approved_price_monthly_cents integer,
      payment_bypassed boolean default false,decision_note text,teacher_dismissed_at timestamptz,admission_completed_at timestamptz,
      payment_type text default 'monthly',approved_price_annual_cents integer,payment_bypass_external boolean default false,
      payment_terms_id uuid,admission_source text default 'application',source_student_invite_id uuid,
      unique(program_id,student_profile_id));
    create table enrollment_request_tracks(enrollment_request_id uuid,program_track_id uuid,created_at timestamptz default now());
    insert into programs values('${id(10)}','${id(20)}');
    grant usage on schema public,auth to anon,authenticated,service_role;
    grant all on all tables in schema public to authenticated,service_role;
    grant execute on all functions in schema public,auth to anon,authenticated,service_role;`);
  await db.exec(await readFile(new URL('../supabase/migrations/20261204060307_protect_family_application_decisions.sql',import.meta.url),'utf8'));
});
after(()=>db.close());
async function asUser(user,query,args=[]){
  await db.query("select set_config('test.uid',$1,false)",[user?id(user):'']);
  await db.exec('set role authenticated');
  try{return await db.query(query,args);}finally{await db.exec('reset role');}
}
async function application(status='pending',extra={}){
  const child=++sequence,request=++sequence;
  await db.query('insert into parent_child_links values($1,$2,$3)',[id(1),id(child),id(20)]);
  const row={id:id(request),mosque_id:id(20),program_id:id(10),student_profile_id:id(child),parent_profile_id:id(1),status,...extra};
  const columns=Object.keys(row);
  await db.query(`insert into enrollment_requests(${columns.join(',')}) values(${columns.map((_,i)=>'$'+(i+1)).join(',')})`,Object.values(row));
  return row;
}
test('family direct writes cannot self-approve, set a price, waive payment or fake completed admission',async()=>{
  const r=await application();
  for(const change of ["status='approved'","approved_price_monthly_cents=1","payment_bypassed=true","payment_bypass_external=true",`payment_terms_id='${id(99)}'`,"admission_completed_at=now()","reviewed_at=now()","decision_note='Approved'"]){
    await assert.rejects(asUser(1,`update enrollment_requests set ${change} where id=$1`,[r.id]),/Only the director|already been reviewed/);
  }
});
test('an approved application cannot be overwritten by the real pending upsert shape',async()=>{
  const r=await application('approved',{approved_price_monthly_cents:10000,reviewed_by:id(9)});
  await assert.rejects(asUser(1,`insert into enrollment_requests(mosque_id,program_id,student_profile_id,parent_profile_id,status)
    values($1,$2,$3,$4,'pending') on conflict(program_id,student_profile_id) do update set status=excluded.status,reviewed_by=null,approved_price_monthly_cents=null`,[r.mosque_id,r.program_id,r.student_profile_id,r.parent_profile_id]),/already been reviewed/);
  assert.equal((await db.query('select approved_price_monthly_cents from enrollment_requests where id=$1',[r.id])).rows[0].approved_price_monthly_cents,10000);
});
test('applications cannot be transferred across children, parents or masjids',async()=>{
  const r=await application();
  for(const change of [`student_profile_id='${id(8)}'`,`parent_profile_id='${id(8)}'`,`mosque_id='${id(8)}'`]){
    await assert.rejects(asUser(1,`update enrollment_requests set ${change} where id=$1`,[r.id]),/transferred|same masjid/);
  }
});
test('current family ownership is checked even if a historic parent ID remains on the application',async()=>{
  const r=await application();
  await db.query('delete from parent_child_links where child_profile_id=$1',[r.student_profile_id]);
  await assert.rejects(asUser(1,'update enrollment_requests set student_dismissed_at=now() where id=$1',[r.id]),/not linked/);
});
test('ordinary pending applications can update their selected terms and sections',async()=>{
  const r=await application();
  await asUser(1,"update enrollment_requests set payment_type='annual',program_track_id=$2,requested_at=now() where id=$1",[r.id,id(50)]);
  await asUser(1,'insert into enrollment_request_tracks values($1,$2,now())',[r.id,id(50)]);
  await asUser(1,'delete from enrollment_request_tracks where enrollment_request_id=$1',[r.id]);
});
test('approved sections cannot be changed or moved into a pending application',async()=>{
  const approved=await application('approved'),pending=await application();
  await db.query('insert into enrollment_request_tracks values($1,$2,now())',[approved.id,id(50)]);
  for(const sql of ['delete from enrollment_request_tracks where enrollment_request_id=$1','update enrollment_request_tracks set enrollment_request_id=$2 where enrollment_request_id=$1']){
    await assert.rejects(asUser(1,sql,sql.startsWith('update')?[approved.id,pending.id]:[approved.id]),/cannot be changed/);
  }
  await assert.rejects(asUser(1,'insert into enrollment_request_tracks values($1,$2,now())',[approved.id,id(51)]),/cannot be changed/);
});
test('cancellation and inbox dismissal retain approval history; completed admission uses withdrawal',async()=>{
  const r=await application('approved',{approved_price_monthly_cents:10000});
  await asUser(1,"update enrollment_requests set status='cancelled',student_dismissed_at=now() where id=$1",[r.id]);
  assert.equal((await db.query('select approved_price_monthly_cents from enrollment_requests where id=$1',[r.id])).rows[0].approved_price_monthly_cents,10000);
  const complete=await application('approved',{admission_completed_at:new Date().toISOString()});
  await asUser(1,'update enrollment_requests set student_dismissed_at=now() where id=$1',[complete.id]);
  await assert.rejects(asUser(1,"update enrollment_requests set status='cancelled' where id=$1",[complete.id]),/already been reviewed/);
});
test('reapplication clears old decisions and payment terms but cannot reset an active enrollment',async()=>{
  const r=await application('cancelled',{approved_price_monthly_cents:10000,payment_terms_id:id(99),payment_bypass_external:true});
  await assert.rejects(asUser(1,"update enrollment_requests set status='pending' where id=$1",[r.id]),/Only the director/);
  await asUser(1,"update enrollment_requests set status='pending',approved_price_monthly_cents=null,payment_terms_id=null,payment_bypass_external=false where id=$1",[r.id]);
  const enrolled=await application('cancelled');
  await db.query("insert into enrollments values($1,$2,'active')",[enrolled.program_id,enrolled.student_profile_id]);
  await assert.rejects(asUser(1,"update enrollment_requests set status='pending' where id=$1",[enrolled.id]),/already enrolled/);
});
test('new applications must be pending and cannot impersonate an invitation',async()=>{
  const child=++sequence;
  await db.query('insert into parent_child_links values($1,$2,$3)',[id(1),id(child),id(20)]);
  for(const extra of [",status) values($1,$2,$3,$4,'approved')",",admission_source) values($1,$2,$3,$4,'direct_invitation')"]){
    await assert.rejects(asUser(1,'insert into enrollment_requests(mosque_id,program_id,student_profile_id,parent_profile_id'+extra,[id(20),id(10),id(child),id(1)]),/Only the director|invitation workflow/);
  }
  await asUser(1,'insert into enrollment_requests(mosque_id,program_id,student_profile_id,parent_profile_id) values($1,$2,$3,$4)',[id(20),id(10),id(child),id(1)]);
});
test('authorized staff, trusted registration RPCs and service-side finalization remain functional',async()=>{
  const r=await application();
  await asUser(9,"update enrollment_requests set status='approved',approved_price_monthly_cents=10000 where id=$1",[r.id]);
  await db.exec(`create function test_finalize(uuid) returns void language sql security definer set search_path=public as $$update enrollment_requests set admission_completed_at=now() where id=$1$$;grant execute on function test_finalize(uuid) to authenticated;`);
  await asUser(1,'select test_finalize($1)',[r.id]);
  await db.exec('set role service_role');
  try{await db.query("update enrollment_requests set payment_terms_id=$2 where id=$1",[r.id,id(99)]);}finally{await db.exec('reset role');}
  assert.ok((await db.query('select admission_completed_at from enrollment_requests where id=$1',[r.id])).rows[0].admission_completed_at);
});
