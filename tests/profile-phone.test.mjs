import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { normalizePhoneNumber } from '../src/lib/phone.ts';

const code = ts.transpileModule(await readFile(new URL('../src/app/api/account/profile/route.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
function profileRoute() {
  const writes = [];
  const db = { auth: { getUser: async () => ({ data: { user: { id: 'adult' } } }) }, from() {
    const q = { update(value) { writes.push(value); return q; }, eq() { return q; }, select() { return q; }, single: async () => ({ data: { id: 'adult' } }), then(resolve, reject) { return Promise.resolve({ error: null }).then(resolve, reject); } };
    return q;
  } };
  const exports = {};
  vm.runInNewContext(code, { exports, Response, Date, Error, require(name) {
    if (name.endsWith('/supabase/service')) return { createSupabaseServiceClient: () => db };
    if (name.endsWith('/monitoring/log-error')) return { logServerError: async () => {} };
    if (name.endsWith('/phone')) return { normalizePhoneNumber };
    throw Error(name);
  } });
  return { writes, run: value => exports.POST(new Request('https://example.test/api/account/profile', { method: 'POST', headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' }, body: JSON.stringify({ field: 'phone', value }) })) };
}
test('profile updates cannot erase or replace the required phone with an invalid number', async () => {
  for (const value of ['', '   ', '12345', 'not a number']) {
    const h = profileRoute();
    assert.equal((await h.run(value)).status, 400);
    assert.equal(h.writes.length, 0);
  }
});
test('profile updates normalize Canadian and explicit international numbers without SMS verification', async () => {
  for (const [value, expected] of [['780 555 1234', '+17805551234'], ['+1 (780) 555-1234', '+17805551234'], ['+44 7700 900123', '+447700900123']]) {
    const h = profileRoute();
    assert.equal((await h.run(value)).status, 200);
    assert.equal(h.writes[0].phone_number, expected);
  }
});
