import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fixture,actors,id,asUser} from './helpers/read-access-fixture.mjs';
let db;
before(async()=>{
 db=await fixture();await db.exec(`create role service_role bypassrls;grant usage on schema public,auth to service_role;grant all on all tables in schema public to service_role;grant execute on all functions in schema public to service_role;alter table program_subscriptions add column if not exists ended_at timestamptz;`);
 await db.exec(await readFile(new URL('../supabase/migrations/20261211025101_registration_opening_tuition.sql',import.meta.url),'utf8'));
});after(async()=>db?.close());
let sequence=9000;
async function application(){const n=++sequence;await db.query(`insert into enrollment_requests(id,mosque_id,program_id,student_profile_id,status) values($1,$2,$3,$4,'pending')`,[id(n),id(100),id(101),id(7000+n)]);return id(n);}
function terms(request,extra={}){return{mosque_id:id(100),program_id:id(101),student_profile_id:id(7000+Number(request.slice(-12))),enrollment_request_id:request,payment_type:'monthly',amount_cents:10000,currency:'cad',billing_start_behavior:'on_payment',billing_end_behavior:'ongoing_until_cancelled',monthly_billing_anchor:'first_of_month',status:'payment_required',approved_by:actors.director,opening_tuition:{month:'2026-12',amountCents:10000,settlement:'due'},...extra};}
async function service(fn){await db.exec('set role service_role');try{return await fn()}finally{await db.exec('reset role')}}
async function save(payload,mode='approval',previous=null){return service(async()=>(await db.query('select save_application_payment_terms($1,$2,$3) data',[payload,mode,previous])).rows[0].data);}
test('approval and its opening tuition are stored together; price changes retain the selected month',async()=>{
 const request=await application(),first=await save(terms(request));
 const approved=(await db.query('select status,payment_terms_id,approved_price_monthly_cents from enrollment_requests where id=$1',[request])).rows[0];
 assert.equal(approved.status,'approved');assert.equal(approved.payment_terms_id,first.id);assert.equal(first.opening_tuition.amountCents,10000);
 const next=await save(terms(request,{amount_cents:12000}),'pricing',first.id);
 assert.equal(next.opening_tuition.month,'2026-12');assert.equal((await db.query('select status from program_payment_terms where id=$1',[first.id])).rows[0].status,'superseded');
});
test('a failed or stale decision cannot leave a partial approval or replace newer terms',async()=>{
 const request=await application();await assert.rejects(save(terms(request,{opening_tuition:{month:'bad',amountCents:10000,settlement:'due'}})),/constraint/);
 assert.equal((await db.query('select status from enrollment_requests where id=$1',[request])).rows[0].status,'pending');
 const t=await save(terms(request));await assert.rejects(save(terms(request),'pricing',null),/changed/);
 assert.equal((await db.query('select status from program_payment_terms where id=$1',[t.id])).rows[0].status,'payment_required');
});
test('simultaneous repeated quote requests share a single operation; obsolete requests cannot replace it',async()=>{
 const request=await application(),t=await save(terms(request));
 const quote={id:'quote-one',fingerprint:'same-month-total',expiresAt:Math.floor(Date.now()/1000)+7200};
 const claim=q=>service(async()=>(await db.query('select claim_opening_checkout($1,$2,$3) data',[t.id,null,q])).rows[0].data);
 assert.equal((await claim(quote)).id,'quote-one');assert.equal((await claim({...quote,id:'quote-two'})).id,'quote-one');
 await assert.rejects(claim({...quote,id:'quote-three',fingerprint:'changed-total'}),/Checkout changed/);
 await assert.rejects(save(terms(request),'pricing',t.id),/Checkout changed/);
 await assert.rejects(save(terms(request,{expected_opening_quote_id:'quote-one'}),'pricing',t.id),/still being prepared/);
});
test('recording a checkout links its current approval atomically and cannot overwrite a superseded one',async()=>{
 const request=await application(),t=await save(terms(request));
 await service(()=>db.query('select claim_opening_checkout($1,null,$2)',[t.id,{id:'op',fingerprint:'one',expiresAt:Math.floor(Date.now()/1000)+3600}]));
 await service(()=>db.query('select record_opening_checkout($1,$2,$3,$4,$5)',[t.id,'op','cs_test','price_test',{}]));
 const sub=(await db.query('select * from program_subscriptions where payment_terms_id=$1',[t.id])).rows[0];assert.equal(sub.status,'checkout_started');assert.equal(sub.student_profile_id,t.student_profile_id);
 const next=await save(terms(request,{amount_cents:12000,expected_opening_quote_id:'op'}),'pricing',t.id);
 await assert.rejects(service(()=>db.query('select record_opening_checkout($1,$2,$3,$4,$5)',[t.id,'op','cs_old','price_old',{}])),/changed/);
 assert.equal((await db.query('select payment_terms_id from enrollment_requests where id=$1',[request])).rows[0].payment_terms_id,next.id);
});
test('an expired provider session can replace its quote, while repeated callers reuse the replacement',async()=>{
 const request=await application(),t=await save(terms(request));
 const q={id:'abandoned',fingerprint:'month',expiresAt:Math.floor(Date.now()/1000)+7200};
 const claim=(previous,quote,replace=false)=>service(async()=>(await db.query('select claim_opening_checkout($1,$2,$3,$4) data',[t.id,previous,quote,replace])).rows[0].data);
 await claim(null,q);const next={...q,id:'replacement'};
 assert.equal((await claim(q.id,next,true)).id,next.id);
 assert.equal((await claim(q.id,{...next,id:'third'},true)).id,next.id);
});
test('cancelling an approval invalidates its terms and rejects a concurrent checkout claim',async()=>{
 const request=await application(),t=await save(terms(request));
 await assert.rejects(service(()=>db.query('select cancel_application_registration($1,$2,false,$3,null)',[request,actors.parent,t.id])),/access required/);
 await service(()=>db.query('select cancel_application_registration($1,$2,false,$3,null)',[request,actors.director,t.id]));
 assert.equal((await db.query('select status from program_payment_terms where id=$1',[t.id])).rows[0].status,'cancelled');
 assert.equal((await db.query('select payment_terms_id from enrollment_requests where id=$1',[request])).rows[0].payment_terms_id,null);
 await assert.rejects(service(()=>db.query('select claim_opening_checkout($1,null,$2)',[t.id,{id:'late'}])),/Registration changed/);
});
test('missing actors and mismatched family ownership cannot save approval terms',async()=>{
 const request=await application();
 await assert.rejects(save(terms(request,{approved_by:null})),/access required/);
 await assert.rejects(save(terms(request,{parent_profile_id:actors.parent})),/ownership changed/);
 assert.equal((await db.query('select status from enrollment_requests where id=$1',[request])).rows[0].status,'pending');
});
test('families cannot call privileged approval or checkout operations',async()=>{
 await assert.rejects(asUser(db,actors.parent,()=>db.query('select save_application_payment_terms($1,$2,null)',[{},'approval'])),/permission denied/);
 await assert.rejects(asUser(db,actors.parent,()=>db.query('select claim_opening_checkout($1,null,$2)',[id(1),{}])),/permission denied/);
});
