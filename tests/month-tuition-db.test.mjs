import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fixture,actors,id,asUser} from './helpers/read-access-fixture.mjs';
let db;
before(async()=>{
 db=await fixture();await db.exec(`create role service_role bypassrls;grant usage on schema public,auth to service_role;grant all on all tables in schema public to service_role;grant execute on all functions in schema public to service_role;alter table program_subscriptions add column if not exists ended_at timestamptz;`);
 for(const file of ['20261203015123_single_cycle_payment_adjustments.sql','20261211025101_registration_opening_tuition.sql','20261211043517_month_tuition_adjustments.sql'])await db.exec(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
});after(async()=>db?.close());
const change=(extra={})=>({source:'subscription',month:'2026-12',tuitionCents:2000,desiredCents:10000,paidCents:2000,fingerprint:'snapshot',previousId:null,periodStart:'2026-12-01T00:00:00Z',periodEnd:'2027-01-01T00:00:00Z',subscriptionId:'sub',accountId:'acct',...extra});
async function service(fn){await db.exec('set role service_role');try{return await fn()}finally{await db.exec('reset role')}}
async function begin(student,actor=actors.finance,extra={}){return service(async()=>(await db.query('select begin_month_tuition_change($1,$2,$3,$4,$5) data',[id(101),student,actor,change(extra),'Tuition correction'])).rows[0].data)}
test('finance permission is required and family callers cannot use privileged tuition operations',async()=>{
 await assert.rejects(begin(actors.child,actors.decider),/Finance access required/);
 await assert.rejects(asUser(db,actors.parent,()=>db.query('select begin_month_tuition_change($1,$2,$3,$4,$5)',[id(101),actors.child,actors.parent,change(),'Reason'])),/permission denied/);
 await assert.rejects(asUser(db,actors.student,()=>db.query('select set_registration_month_tuition($1,$2,$3,null,$4)',[id(602),actors.student,id(1),{}])),/permission denied/);
});
test('one student cannot have competing confirmations; the original operation can be leased only once',async()=>{
 const op=await begin(actors.child);assert.equal(op.kind,'tuition');
 await assert.rejects(begin(actors.child),/Tuition changed|Another payment change/);
 assert.equal((await service(()=>db.query('select claim_month_tuition_change($1) claimed',[op.id]))).rows[0].claimed,true);
 assert.equal((await service(()=>db.query('select claim_month_tuition_change($1) claimed',[op.id]))).rows[0].claimed,false);
 await db.query("update program_cycle_adjustments set status='applied' where id=$1",[op.id]);
 await assert.rejects(begin(actors.child),/Tuition changed/);
 const next=await begin(actors.child,actors.finance,{previousId:op.id,tuitionCents:10000,desiredCents:8000});assert.notEqual(next.id,op.id);
 await db.query("update program_cycle_adjustments set status='applied' where id=$1",[next.id]);
});
test('existing external-payment operations cannot race a month tuition change',async()=>{
 const op=await begin(actors.student);
 await assert.rejects(service(()=>db.query(`insert into program_cycle_adjustments(program_id,student_profile_id,actor_profile_id,target_key,target,kind,month,amount_cents,currency,period_start,period_end,reason,received_on) values($1,$2,$3,'external-race','invoice','external','2026-12',2000,'cad','2026-12-01','2027-01-01','External transfer','2026-12-10')`,[id(101),actors.student,actors.finance])),/Another payment change/);
 await db.query("update program_cycle_adjustments set status='applied' where id=$1",[op.id]);
});
test('pending registration changes retain the monthly price, clear expired checkout and reject stale or completed requests',async()=>{
 await db.query("update enrollment_requests set status='approved',payment_terms_id=$1 where id=$2",[id(9801),id(602)]);
 await db.query(`insert into program_payment_terms(id,enrollment_request_id,program_id,mosque_id,student_profile_id,parent_profile_id,payment_type,amount_cents,currency,billing_start_behavior,billing_end_behavior,monthly_billing_anchor,status,opening_tuition) values($1,$2,$3,$4,$5,$6,'monthly',10000,'cad','on_payment','ongoing_until_cancelled','first_of_month','payment_required',$7)`,[id(9801),id(602),id(101),id(100),actors.child,actors.parent,{month:'2026-12',amountCents:10000,settlement:'due'}]);
 const save=(termsId=id(9801),actor=actors.finance)=>service(()=>db.query('select set_registration_month_tuition($1,$2,$3,null,$4)',[id(602),actor,termsId,{month:'2026-12',amountCents:0,settlement:'waiver'}]));
 await assert.rejects(save(id(9801),actors.decider),/Finance access required/);
 await save();const saved=(await db.query('select amount_cents,opening_tuition from program_payment_terms where id=$1',[id(9801)])).rows[0];assert.equal(saved.amount_cents,10000);assert.equal(saved.opening_tuition.amountCents,0);
 await assert.rejects(save(id(1)),/Registration changed/);
 await db.query('update enrollment_requests set admission_completed_at=now() where id=$1',[id(602)]);await assert.rejects(save(),/Registration changed/);
});
