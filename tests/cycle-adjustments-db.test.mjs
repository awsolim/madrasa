import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
const db = new PGlite();
const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
before(async()=>{
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table programs(id uuid primary key); create table profiles(id uuid primary key); create table enrollment_requests(id uuid primary key);
    create table program_finance_audit_events(program_id uuid,student_profile_id uuid,actor_profile_id uuid,event_type text,summary text,metadata jsonb);
    grant insert on program_finance_audit_events to service_role;
    insert into programs values('${id(1)}'); insert into profiles values('${id(2)}'),('${id(3)}');`);
  const sql=await readFile(new URL('../supabase/migrations/20261203015123_single_cycle_payment_adjustments.sql',import.meta.url),'utf8');
  await db.exec(sql); await db.exec(sql);
});
after(()=>db.close());
const insert=async(key,kind='waiver')=>(await db.query(`insert into program_cycle_adjustments(program_id,student_profile_id,actor_profile_id,target_key,target,kind,month,amount_cents,currency,period_start,period_end,reason,received_on)
 values($1,$2,$3,$4,'invoice',$5,'2026-12',10000,'cad','2026-12-01','2027-01-01','Confirmed by director',$6) returning id`,[id(1),id(2),id(3),key,kind,kind==='external'?'2026-12-02':null])).rows[0].id;
test('duplicate targets are rejected and concurrent confirmations have one lease',async()=>{
  const op=await insert('invoice:one');
  await assert.rejects(insert('invoice:one'),/unique/);
  const result=await Promise.all([db.query('select claim_cycle_adjustment($1) as ok',[op]),db.query('select claim_cycle_adjustment($1) as ok',[op])]);
  assert.equal(result.filter(r=>r.rows[0].ok).length,1);
});
test('state changes append an attributed audit once; repeated completion does not duplicate it',async()=>{
  const op=await insert('invoice:two','external');
  await db.query("update program_cycle_adjustments set status='applied' where id=$1",[op]);
  await db.query("update program_cycle_adjustments set status='applied' where id=$1",[op]);
  const events=(await db.query("select * from program_finance_audit_events where metadata->>'adjustmentId'=$1",[op])).rows;
  assert.equal(events.length,1);assert.equal(events[0].actor_profile_id,id(3));assert.equal(events[0].metadata.amountCents,10000);assert.equal(events[0].metadata.receivedOn,'2026-12-02');
});
test('browser roles cannot read/write payment exceptions or claim operations',async()=>{
  for(const role of ['anon','authenticated']){
    assert.equal((await db.query(`select has_table_privilege('${role}','program_cycle_adjustments','select') as ok`)).rows[0].ok,false);
    assert.equal((await db.query(`select has_table_privilege('${role}','program_cycle_adjustments','insert') as ok`)).rows[0].ok,false);
    assert.equal((await db.query(`select has_function_privilege('${role}','claim_cycle_adjustment(uuid)','execute') as ok`)).rows[0].ok,false);
  }
});
