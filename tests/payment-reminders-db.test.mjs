import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
const db = new PGlite();
const uuid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table programs(id uuid primary key); create table profiles(id uuid primary key);
    insert into programs values ('${uuid(1)}'); insert into profiles values ('${uuid(2)}'),('${uuid(3)}'),('${uuid(4)}');
    create function can_manage_program_finances(uuid,uuid) returns boolean language sql as $$ select $2 = '${uuid(4)}'::uuid $$;`);
  await db.exec(await readFile(new URL('../supabase/migrations/20261130203000_unpaid_invoice_reminders.sql', import.meta.url), 'utf8'));
});
after(() => db.close());
const claim = (invoice, actor = uuid(4)) => db.query('select claim_invoice_payment_reminder($1,$2,$3,$4,$5) as attempt', [uuid(1), invoice, uuid(2), uuid(3), actor]);
test('two concurrent staff requests produce only one reservation', async () => {
  const results = await Promise.all([claim('in_race'), claim('in_race')]);
  assert.equal(results.filter(r => r.rows[0].attempt).length, 1);
});
test('failed or uncertain delivery remains protected for 24 hours; next day gets a new attempt', async () => {
  const first = (await claim('in_retry')).rows[0].attempt;
  await db.exec("update invoice_payment_reminders set status='failed' where invoice_id='in_retry'");
  assert.equal((await claim('in_retry')).rows[0].attempt, null);
  await db.exec("update invoice_payment_reminders set attempted_at=now()-interval '24 hours 1 second' where invoice_id='in_retry'");
  const next = (await claim('in_retry')).rows[0].attempt;
  assert.ok(next); assert.notEqual(first, next);
});
test('missing finance permission cannot reserve an invoice', async () => {
  await assert.rejects(claim('in_denied', uuid(2)), /Finance access required/);
});
test('browser roles cannot read payer logs or invoke the reservation function', async () => {
  for (const role of ['anon', 'authenticated']) {
    assert.equal((await db.query(`select has_table_privilege('${role}','invoice_payment_reminders','select') as allowed`)).rows[0].allowed, false);
    assert.equal((await db.query(`select has_function_privilege('${role}','claim_invoice_payment_reminder(uuid,text,uuid,uuid,uuid)','execute') as allowed`)).rows[0].allowed, false);
  }
  assert.equal((await db.query("select relrowsecurity from pg_class where relname='invoice_payment_reminders'")).rows[0].relrowsecurity, true);
});
