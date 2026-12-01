// Disposable Stripe sandbox contract check. No live keys, database, or emails.
import Stripe from 'stripe';
import assert from 'node:assert/strict';
import { monthlyCheckoutPlan, monthlyCheckoutTiming, monthlyOpeningLineItems, monthlyOpeningMetadata, monthlyBillingEndDate } from '../src/lib/stripe/billing-anchor.ts';
import { invoiceBillingCoverage } from '../src/lib/finance/invoice-coverage.ts';
import { checkSubscriptionBillingMonth } from '../src/lib/finance/billing-month.ts';

if (process.env.MADRASA_TEST_ENVIRONMENT !== 'true' || !process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_')) throw Error('Requires the isolated Stripe sandbox environment.');
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { timeout: 12000, maxNetworkRetries: 0 });
const timeZone = 'America/Resolute';
// Use an upcoming opening window so the trial end is always in the future.
const now = new Date();
const simulated = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2, 18));
const plan = monthlyCheckoutPlan({ monthly_billing_anchor: 'first_of_month', schedule_timezone: timeZone }, simulated);
const metadata = monthlyOpeningMetadata(plan, 10000);
let product, session, customer, clock;
try {
  product = await stripe.products.create({ name: 'Disposable calendar opening tuition test' });
  const price = await stripe.prices.create({ product: product.id, currency: 'cad', unit_amount: 10000, recurring: { interval: 'month' } });
  session = await stripe.checkout.sessions.create({
    mode: 'subscription', line_items: [{ price: price.id, quantity: 1 }, ...monthlyOpeningLineItems(plan, product.id, 10000)],
    subscription_data: { ...monthlyCheckoutTiming(plan), metadata }, metadata,
    success_url: 'https://example.com/success', cancel_url: 'https://example.com/cancel',
  });
  assert.equal(session.amount_total, 10000, 'hosted Checkout must collect exactly full tuition now');
  assert.equal(session.payment_status, 'unpaid', 'must require actual payment, not no_payment_required');
  const lines = await stripe.checkout.sessions.listLineItems(session.id);
  assert.equal(lines.data.reduce((sum, line) => sum + line.amount_total, 0), 10000);

  clock = await stripe.testHelpers.testClocks.create({ frozen_time: Math.floor(simulated.getTime() / 1000), name: 'Calendar opening contract test' });
  customer = await stripe.customers.create({ test_clock: clock.id, name: 'Disposable calendar opening test' });
  const method = await stripe.paymentMethods.attach('pm_card_visa', { customer: customer.id });
  let subscription = await stripe.subscriptions.create({
    customer: customer.id, default_payment_method: method.id, items: [{ price: price.id }],
    ...monthlyCheckoutTiming(plan), metadata,
    add_invoice_items: [{ price_data: { currency: 'cad', product: product.id, unit_amount: 10000 }, quantity: 1 }],
    expand: ['latest_invoice'],
  });
  const invoice = subscription.latest_invoice;
  assert.equal(invoice.status, 'paid');
  assert.equal(invoice.amount_paid, 10000);
  assert.equal(subscription.billing_cycle_anchor, plan.billingAnchor);
  const coverage = invoiceBillingCoverage(invoice);
  assert.equal(coverage.complete, true);
  assert.equal(coverage.periods[0].end, plan.billingAnchor);
  const check = checkSubscriptionBillingMonth({ status: subscription.status, startedAt: subscription.start_date, periodStart: subscription.start_date, periodEnd: plan.billingAnchor, firstChargeAt: plan.billingAnchor, freeUntil: null }, [{
    id: invoice.id, status: invoice.status, amountRemaining: invoice.amount_remaining, amountPaid: invoice.amount_paid, currency: invoice.currency,
    paidAt: invoice.status_transitions.paid_at, dueAt: invoice.created, periodStart: coverage.periods[0].start, periodEnd: coverage.periods[0].end, periods: coverage.periods,
  }], true, simulated.getTime() / 1000 + 3600, simulated.toISOString().slice(0, 7), timeZone);
  assert.equal(check.label, 'Paid');

  // Fixed-length program scheduling must preserve the deferred recurring start.
  const schedule = await stripe.subscriptionSchedules.create({ from_subscription: subscription.id });
  for (const months of [3, 1]) await stripe.subscriptionSchedules.update(schedule.id, { end_behavior: 'cancel', phases: [{
    start_date: schedule.phases[0].start_date, trial_end: schedule.phases[0].trial_end,
    items: [{ price: price.id, quantity: 1 }], end_date: monthlyBillingEndDate(plan.billingAnchor, months - 1, timeZone), metadata,
  }] });
  subscription = await stripe.subscriptions.retrieve(subscription.id);
  assert.equal(subscription.trial_end, plan.billingAnchor);
  assert.equal(subscription.billing_cycle_anchor, plan.billingAnchor);
  const invoices = await stripe.invoices.list({ subscription: subscription.id });
  assert.equal(invoices.data.filter(item => item.amount_paid > 0).length, 1, 'scheduling must not double-charge');
  console.log('PASS: real sandbox Checkout collects $100, initial invoice is paid, tuition is classified Paid, next billing is on the first, fixed-duration scheduling preserves the date without another charge.');
} finally {
  if (session?.status === 'open') await stripe.checkout.sessions.expire(session.id);
  if (clock) await stripe.testHelpers.testClocks.del(clock.id);
  else if (customer) await stripe.customers.del(customer.id);
  if (product) await stripe.products.update(product.id, { active: false });
}
