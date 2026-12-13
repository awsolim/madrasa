import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { createHash } from 'node:crypto';
import * as helpers from '../src/lib/finance/payment-reminder.ts';
import {coverage} from './helpers/opening-tuition.mjs';
const code = ts.transpileModule(await readFile(new URL('../src/lib/finance/payment-standing.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
function harness({ emailEnabled = true, cooldown = false, processing = false, paid = false, mismatch = false, noPayer = false, databaseError = false } = {}) {
  const calls = [];
  const bill = { id: 'in_due', amountCents: 6000, currency: 'cad', dueAt: '2026-11-01T06:00:00Z', periodStart: '2026-11-01T06:00:00Z', periodEnd: '2026-12-01T06:00:00Z' };
  const invoice = { id: 'in_due', status: paid ? 'paid' : 'open', amount_remaining: paid ? 0 : 6000, amount_paid: 0, status_transitions: {}, customer_email: mismatch ? 'different@example.test' : 'parent@example.test', hosted_invoice_url: 'https://invoice.stripe.com/i/secure', next_payment_attempt: null };
  const db = { from(table) {
    const filters = [];
    const q = { select() { return q; }, eq(k, v) { filters.push([k, v]); return q; }, in() { return q; }, not() { return q; }, order() { return q; }, limit() { return q; }, maybeSingle() { return resolve(true); }, then(yes, no) { return resolve(false).then(yes, no); } };
    async function resolve(single) {
      calls.push([table, filters]);
      let data = [];
      if (table === 'program_subscriptions') data = [{ stripe_subscription_id: 'sub_class_child', stripe_account_id: 'acct_class' }];
      if (table === 'parent_child_links') data = [{ parent_profile_id: 'parent' }];
      if (table === 'enrollment_requests') data = [{ parent_profile_id: 'parent' }];
      if (table === 'profiles') data = filters.some(([k, v]) => k === 'id' && v === 'child') ? [{ id: 'child', full_name: 'Child', email: 'child@example.test', account_type: 'child' }] : noPayer ? [] : [{ id: 'parent', full_name: 'Parent', email: 'parent@example.test' }];
      if (table === 'notification_delivery_preferences') data = [{ email_enabled: emailEnabled }];
      if (table === 'invoice_payment_reminders') data = cooldown ? [{ invoice_id: 'in_due', attempted_at: new Date().toISOString(), sent_at: new Date().toISOString(), status: 'sent' }] : [];
      return { data: single ? data[0] ?? null : data, error: databaseError ? Error('database unavailable') : null };
    }
    return q;
  } };
  const stripe = { invoices: { retrieve: async id => { calls.push(['invoice', id]); return invoice; } }, invoicePayments: { list: async () => ({ has_more: false, data: processing ? [{ payment: { payment_intent: { status: 'processing' } } }] : [] }) } };
  const exports = {};
  vm.runInNewContext(code, { exports, Date, Intl, URL, require: name => {
    if (name === 'server-only') return {};
    if (name === 'node:crypto') return { createHash };
    if (name.endsWith('/stripe/server')) return { getStripe: () => stripe, shouldUseStripeConnect: () => true };
    if (name === './payment-reminder') return helpers;
    if (name === './invoice-coverage') return { invoiceBillingCoverage: () => ({ complete: true, periods: [] }), subscriptionBillingPeriod: coverage.subscriptionBillingPeriod };
    if (name === './billing-month') return { mergeBillingMonthChecks: checks => checks[0] };
    if (name === './cycle-adjustment-server') return {readCycleAdjustments:async()=>[]};
    if (name === './check-stripe-billing') return { checkStripeBilling: async (_stripe, subscription, options, _deadline, month, observe, _adjustments, observeSubscription) => { calls.push(['subscription', subscription, options.stripeAccount, month?.value]); observeSubscription?.({id:subscription,status:'active',cancel_at_period_end:false,pause_collection:null,items:{data:[{current_period_start:1797134311,current_period_end:1799812711,price:{unit_amount:0,recurring:{interval:'month'}}}]},schedule:'schedule',metadata:{calendar_alignment:'v1',calendar_alignment_phase:'bridge',calendar_alignment_bridge_start:'1797134311',calendar_alignment_bridge_end:'1798815600'}}); observe([invoice]); return { bills: [bill], checkedAt: new Date().toISOString() }; } };
    throw Error(name);
  } });
  return { calls, standing:()=>exports.loadPaymentStanding(db,'class','child',undefined,false),run: () => exports.previewStudentReminders(db, { id: 'class', title: 'Class', mosque_id: 'mosque', schedule_timezone: 'America/Resolute' }, 'child', '2026-11') };
}
test('uses the linked parent, scoped class subscriptions and actual selected month', async () => {
  const h = harness(); const [result] = await h.run();
  assert.equal(result.preview.email, 'parent@example.test'); assert.equal(result.preview.recipientId, 'parent');
  assert.equal(result.preview.studentName, 'Child'); assert.equal(result.preview.eligible, true);
  assert.match(result.preview.message, /\$60\.00/); assert.match(result.preview.message, /Do not start another subscription/);
  assert.deepEqual(h.calls.find(c => c[0] === 'subscription'), ['subscription', 'sub_class_child', 'acct_class', '2026-11']);
  for (const table of ['program_subscriptions', 'program_payment_terms']) {
    const query = h.calls.find(c => c[0] === table)[1]; assert.ok(query.some(([k, v]) => k === 'program_id' && v === 'class')); assert.ok(query.some(([k, v]) => k === 'student_profile_id' && v === 'child'));
  }
});
test('opted out, recently reminded, ambiguous payer and processing invoices are excluded', async () => {
  for (const options of [{ emailEnabled: false }, { cooldown: true }, { mismatch: true }, { noPayer: true }, { processing: true }]) {
    const [entry] = await harness(options).run(); assert.equal(entry.preview.eligible, false); assert.ok(entry.preview.unavailableReason);
  }
});
test('a fresh Stripe retrieval removes an invoice that has now been paid', async () => {
  assert.equal((await harness({ paid: true }).run()).length, 0);
});
test('database failures fail closed instead of guessing recipients', async () => {
  await assert.rejects(harness({ databaseError: true }).run(), /Could not verify/);
});
test('payment standing includes the freshly checked lifecycle of the current Stripe subscription',async()=>{
 const result=await harness().standing();assert.equal(result.standing.subscription.id,'sub_class_child');assert.equal(result.standing.subscription.status,'active');assert.equal(result.standing.subscription.cancelAtPeriodEnd,false);
 assert.equal(result.standing.subscription.periodEnd,'2027-01-01T15:00:00.000Z');
});
