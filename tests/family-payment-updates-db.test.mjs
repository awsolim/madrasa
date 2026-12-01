import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
const db = new PGlite();
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table program_subscriptions(id uuid primary key); create table profiles(id uuid primary key);
    insert into program_subscriptions values('${id(1)}'); insert into profiles values('${id(2)}');`);
  await db.exec(await readFile(new URL('../supabase/migrations/20261201172831_subscription_payment_method_updates.sql',import.meta.url),'utf8'));
});
after(() => db.close());
const begin = async () => (await db.query('select begin_subscription_payment_method_update($1,$2) as id',[id(1),id(2)])).rows[0].id;
const claim = async (op,session='cs_latest') => (await db.query('select claim_subscription_payment_method_update($1,$2,$3) as ok',[id(1),op,session])).rows[0].ok;
test('superseded setup sessions cannot claim or change a payment method',async () => {
  const old = await begin(), latest = await begin();
  await db.query('update subscription_payment_method_updates set checkout_session_id=$1 where operation_id=$2',['cs_latest',latest]);
  assert.equal(await claim(old),false); assert.equal(await claim(latest,'cs_wrong'),false);
  assert.equal(await claim(latest),true); assert.equal(await claim(latest),false);
  assert.equal(await begin(),null,'cannot replace an update while its webhook is processing');
  await db.exec("update subscription_payment_method_updates set lease_until=now()-interval '1 second'");
  assert.equal(await claim(latest),true,'interrupted work can be retried');
  await db.exec("update subscription_payment_method_updates set status='completed',lease_until=null");
  assert.equal(await claim(latest),false,'completed webhook is idempotent');
  assert.ok(await begin(),'payer can start a later update');
});
test('browser roles cannot read, reserve or claim payment updates',async () => {
  for (const role of ['anon','authenticated']) {
    assert.equal((await db.query(`select has_table_privilege('${role}','subscription_payment_method_updates','select') as ok`)).rows[0].ok,false);
    assert.equal((await db.query(`select has_function_privilege('${role}','begin_subscription_payment_method_update(uuid,uuid)','execute') as ok`)).rows[0].ok,false);
    assert.equal((await db.query(`select has_function_privilege('${role}','claim_subscription_payment_method_update(uuid,uuid,text)','execute') as ok`)).rows[0].ok,false);
  }
});
