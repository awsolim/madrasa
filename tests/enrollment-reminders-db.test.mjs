import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const db=new PGlite();const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
before(async()=>{
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create table profiles(id uuid primary key);create table programs(id uuid primary key);
 create table enrollment_requests(id uuid primary key,program_id uuid,status text,admission_completed_at timestamptz,payment_bypassed boolean,parent_profile_id uuid,student_profile_id uuid);
 insert into profiles values('${id(2)}'),('${id(3)}'),('${id(4)}');insert into programs values('${id(1)}');
 insert into enrollment_requests values('${id(5)}','${id(1)}','approved',null,false,'${id(2)}','${id(3)}');
 create function can_manage_program_finances(uuid,uuid) returns boolean language sql as $$select $2='${id(4)}'::uuid$$;
 create function can_decide_program_applications(uuid,uuid) returns boolean language sql as $$select $2='${id(4)}'::uuid$$;`);
 await db.exec(await readFile(new URL('../supabase/migrations/20261201192153_enrollment_completion_reminders.sql',import.meta.url),'utf8'));
});after(()=>db.close());
const claim=async(recipient=id(2),actor=id(4))=>(await db.query('select claim_enrollment_completion_reminder($1,$2,$3) as id',[id(5),recipient,actor])).rows[0].id;
test('shared reservation permits one attempt per application every 24 hours',async()=>{
 assert.equal(await claim(id(3)),null,'must target the actual parent, not the child');
 await assert.rejects(claim(id(2),id(3)),/access required/);
 const results=await Promise.all([claim(),claim()]);assert.equal(results.filter(Boolean).length,1);
 await db.exec("update enrollment_completion_reminders set attempted_at=now()-interval '24 hours 1 second'");assert.ok(await claim());
 await db.exec("update enrollment_requests set admission_completed_at=now()");
 await db.exec("update enrollment_completion_reminders set attempted_at=now()-interval '25 hours'");assert.equal(await claim(),null);
});
test('browser roles cannot access reminder records or bypass the API',async()=>{
 for(const role of ['anon','authenticated']){
 assert.equal((await db.query(`select has_table_privilege('${role}','enrollment_completion_reminders','select') as ok`)).rows[0].ok,false);
 assert.equal((await db.query(`select has_function_privilege('${role}','claim_enrollment_completion_reminder(uuid,uuid,uuid)','execute') as ok`)).rows[0].ok,false);
 }
});
