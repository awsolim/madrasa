import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { deliverPaymentReminder } from '../src/lib/finance/deliver-payment-reminder.ts';
import { reminderCooldown, stripeInvoiceUrl, paymentPeriod } from '../src/lib/finance/payment-reminder.ts';
import * as month from '../src/lib/finance/billing-month.ts';

const entry = { fingerprint: 'approved', eligible: true };
function delivery(changes = {}) {
  const calls = [];
  return { calls, deps: {
    claim: async () => { calls.push('claim'); return 'attempt'; },
    stillUnpaid: async () => { calls.push('check'); return true; },
    send: async key => { calls.push(['send', key]); return { skipped: false }; },
    record: async (key, sent) => { calls.push(['record', key, sent]); }, ...changes,
  } };
}
test('does not send changed or ineligible previews', async () => {
  const h = delivery();
  assert.equal(await deliverPaymentReminder(entry, 'forged', h.deps), 'changed');
  assert.equal(await deliverPaymentReminder({ ...entry, eligible: false }, 'approved', h.deps), 'skipped');
  assert.deepEqual(h.calls, []);
});
test('a simultaneous claim or cooldown prevents sending', async () => {
  const h = delivery({ claim: async () => null });
  assert.equal(await deliverPaymentReminder(entry, 'approved', h.deps), 'skipped');
  assert.deepEqual(h.calls, []);
});
test('reservation failure stops only that invoice, without sending', async () => {
  const h = delivery({ claim: async () => { throw Error('database unavailable'); } });
  assert.equal(await deliverPaymentReminder(entry, 'approved', h.deps), 'failed');
  assert.deepEqual(h.calls, []);
});
test('paid during preview, or processing payment, never sends', async () => {
  const h = delivery({ stillUnpaid: async () => false });
  assert.equal(await deliverPaymentReminder(entry, 'approved', h.deps), 'skipped');
  assert.deepEqual(h.calls, ['claim', ['record', 'attempt', false]]);
});
test('successful delivery uses reserved attempt and records success', async () => {
  const h = delivery();
  assert.equal(await deliverPaymentReminder(entry, 'approved', h.deps), 'sent');
  assert.deepEqual(h.calls, ['claim', 'check', ['send', 'attempt'], ['record', 'attempt', true]]);
});
test('provider timeout is an uncertain failure, never an automatic retry', async () => {
  let count = 0;
  const h = delivery({ send: async () => { count++; throw Error('timeout'); } });
  assert.equal(await deliverPaymentReminder(entry, 'approved', h.deps), 'failed');
  assert.equal(count, 1);
  assert.deepEqual(h.calls.at(-1), ['record', 'attempt', false]);
});
test('logging failure after acceptance must not report the email unsent', async () => {
  const h = delivery({ record: async () => { throw Error('db unavailable'); } });
  assert.equal(await deliverPaymentReminder(entry, 'approved', h.deps), 'sent-unrecorded');
});
test('test delivery suppression is not counted as sent', async () => {
  const h = delivery({ send: async () => ({ skipped: true }) });
  assert.equal(await deliverPaymentReminder(entry, 'approved', h.deps), 'skipped');
  assert.deepEqual(h.calls.at(-1), ['record', 'attempt', false]);
});
test('rolling cooldown crosses midnight and expires at exactly 24 hours', () => {
  const then = '2026-11-29T23:55:00Z';
  assert.equal(reminderCooldown(then, Date.parse('2026-11-30T00:05:00Z')), '2026-11-30T23:55:00.000Z');
  assert.equal(reminderCooldown(then, Date.parse('2026-11-30T23:55:00Z')), null);
});
test('payment links accept only private HTTPS Stripe invoice pages', () => {
  for (const url of ['javascript:alert(1)', 'https://invoice.stripe.com.evil.test/i', 'http://invoice.stripe.com/i', 'https://user@invoice.stripe.com/i']) assert.equal(stripeInvoiceUrl(url), null);
  assert.equal(stripeInvoiceUrl('https://invoice.stripe.com/i/abc'), 'https://invoice.stripe.com/i/abc');
  assert.equal(paymentPeriod('2026-11-29T06:00:00Z', '2026-12-29T06:00:00Z', 'America/Resolute'), 'Nov 29, 2026 – Dec 28, 2026');
});

const code = ts.transpileModule(await readFile(new URL('../src/app/api/programs/[programId]/finance/payment-reminders/route.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
function route({ permitted = true, user = true, entries = [], failPreview = false } = {}) {
  const calls = [];
  const db = { auth: { getUser: async () => ({ data: { user: user ? { id: 'actor' } : null } }) }, from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { id: 'class', title: 'Class', schedule_timezone: 'UTC' } }) }) }) }) };
  const exports = {};
  vm.runInNewContext(code, { exports, Response, Date, process: { env: { RESEND_API_KEY: 'fake', RESEND_FROM_EMAIL: 'fake' } }, require: name => {
    if (name.endsWith('/finance/auth')) return { requireProgramFinanceAccess: async () => permitted ? { ok: true } : { ok: false, status: 403, error: 'denied' } };
    if (name.endsWith('/supabase/service')) return { createSupabaseServiceClient: () => db };
    if (name.endsWith('/finance/billing-month')) return month;
    if (name.endsWith('/finance/payment-standing')) return { previewStudentReminders: async () => { calls.push('preview'); if (failPreview) throw Error('Stripe unavailable'); return entries; } };
    if (name.endsWith('/finance/enrollment-reminder')) return { previewEnrollmentReminders: async () => { calls.push('enrollment-preview'); return entries; }, sendEnrollmentReminder: async () => { calls.push('enrollment-send'); return 'sent'; } };
    if (name.endsWith('/finance/deliver-payment-reminder')) return { deliverPaymentReminder: async () => { calls.push('send'); return 'sent'; } };
    if (name.endsWith('/email/resend') || name.endsWith('/finance/audit') || name.endsWith('/stripe/server')) return {};
    throw Error(name);
  } });
  return { calls, run: (body, token = 'Bearer fake') => exports.POST(new Request('https://madrasa.ca/api', { method: 'POST', headers: token ? { authorization: token } : {}, body: JSON.stringify(body) }), { params: Promise.resolve({ programId: 'class' }) }) };
}
const body = { action: 'preview', studentIds: ['00000000-0000-0000-0000-000000000001'] };
test('authorization precedes invoice access', async () => {
  for (const [options, token, status] of [[{}, '', 401], [{ user: false }, 'Bearer fake', 401], [{ permitted: false }, 'Bearer fake', 403]]) {
    const h = route(options); assert.equal((await h.run(body, token)).status, status); assert.deepEqual(h.calls, []);
  }
});
test('preview never sends and never exposes private invoice URLs', async () => {
  const h = route({ entries: [{ preview: { invoiceId: 'in_1', fingerprint: 'f' }, url: 'https://invoice.stripe.com/private' }] });
  const response = await h.run(body);
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(JSON.stringify(await response.json()).includes('private'), false); assert.deepEqual(h.calls, ['preview']);
});
test('rejects a changed recipient or balance before any delivery', async () => {
  const h = route({ entries: [{ preview: { invoiceId: 'in_1', fingerprint: 'new' }, url: 'private' }] });
  assert.equal((await h.run({ ...body, action: 'send', confirmed: [{ invoiceId: 'in_1', fingerprint: 'old' }] })).status, 409);
  assert.deepEqual(h.calls, ['preview']);
});
test('an invoice settled since preview is skipped', async () => {
  const h = route(); const response = await h.run({ ...body, action: 'send', confirmed: [{ invoiceId: 'in_paid', fingerprint: 'f' }] });
  const result = await response.json(); assert.equal(result.sent, 0); assert.equal(result.skipped, 1); assert.deepEqual(h.calls, ['preview']);
});
test('failed Stripe verification is visible and never converted to a payable invoice', async () => {
  const h = route({ failPreview: true }); const result = await (await h.run(body)).json();
  assert.equal(result.entries.length, 0); assert.equal(result.warnings.length, 1); assert.deepEqual(h.calls, ['preview']);
});
test('invalid actions, unbounded batches and unpreviewed sends are rejected', async () => {
  for (const invalid of [{ ...body, action: 'send' }, { ...body, studentIds: Array(21).fill(body.studentIds[0]) }, { ...body, action: 'delete' }, { ...body, month: '2026-13' }]) {
    const h = route(); assert.equal((await h.run(invalid)).status, 400); assert.deepEqual(h.calls, []);
  }
});
test('awaiting-enrollment-only batches preview and send without treating applicants as unpaid invoices',async()=>{
  const entries=[{preview:{kind:'enrollment',invoiceId:'enrollment:request',requestId:body.studentIds[0],studentId:'child',fingerprint:'approved'},url:''}];
  const h=route({entries});const payload={action:'preview',studentIds:[],requestIds:body.studentIds};
  assert.equal((await h.run(payload)).status,200);assert.deepEqual(h.calls,['enrollment-preview']);
  const response=await h.run({...payload,action:'send',confirmed:[{invoiceId:'enrollment:request',fingerprint:'approved'}]});
  assert.equal((await response.json()).sent,1);assert.deepEqual(h.calls,['enrollment-preview','enrollment-preview','enrollment-send']);
});
