import "server-only";
import type Stripe from "stripe";
import { checkSubscriptionBilling, type BillingCheck, type InvoiceEvidence } from "@/lib/finance/billing-check";
import { checkSubscriptionBillingMonth } from "@/lib/finance/billing-month";
import { invoiceBillingCoverage } from "@/lib/finance/invoice-coverage";
import { readCycleAdjustments } from "@/lib/finance/cycle-adjustment-server";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { billingMonth } from "@/lib/finance/billing-month";
import type { CycleAdjustmentRecord } from "./cycle-adjustment";

// Bounded, read-only checks. A truncated history is explicitly 'Review needed'.
// There is no recurring polling and no Stripe or database mutation here.
export async function checkStripeBilling(stripe: Stripe, subscriptionId: string, options: Stripe.RequestOptions | undefined, deadline = Date.now() + 25_000, month?: { value: string; timeZone: string }, observe?: (invoices: Stripe.Invoice[]) => void, knownAdjustments?: CycleAdjustmentRecord[], observeSubscription?: (subscription: Stripe.Subscription) => void): Promise<BillingCheck> {
  function requestOptions() {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("Billing check time limit reached.");
    return { ...options, timeout: Math.min(8_000, remaining), maxNetworkRetries: 0 };
  }
  const subscription = await stripe.subscriptions.retrieve(subscriptionId, {}, requestOptions());
  observeSubscription?.(subscription);
  const adjustments = knownAdjustments ?? (subscription.metadata.program_id ? await readCycleAdjustments(createSupabaseServiceClient(), subscription.metadata.program_id, subscription.metadata.student_profile_id) : []);
  const invoices: InvoiceEvidence[] = [];
  let startingAfter: string | undefined;
  let complete = false;
  let completeLines = true;
  for (let page = 0; page < 3; page++) {
    const result = await stripe.invoices.list({ subscription: subscriptionId, limit: 100, expand: ["data.discounts.source.coupon"], ...(startingAfter ? { starting_after: startingAfter } : {}) }, requestOptions());
    observe?.(result.data);
    for (const invoice of result.data) {
      const coverage = invoiceBillingCoverage(invoice);
      const periods = coverage.periods;
      completeLines &&= coverage.complete;
      const periodStart = periods.length ? Math.min(...periods.map(period => period.start)) : invoice.period_start;
      const periodEnd = periods.length ? Math.max(...periods.map(period => period.end)) : invoice.period_end;
      invoices.push({
        settlement: invoice.status === "paid" ? adjustments.find(a =>
          (a.status === "applied" && a.stripe_invoice_id === invoice.id && (a.kind === "external" || invoice.amount_paid === 0)) ||
          (a.target === "next" && ["scheduled", "applied"].includes(a.status) && a.stripe_subscription_id === subscriptionId && invoice.total === 0 && coverage.complete && periods.length === 1 && periods[0].start * 1000 === Date.parse(a.period_start) && periods[0].end * 1000 === Date.parse(a.period_end) && invoice.discounts.some(d => typeof d !== "string" && (typeof d.source.coupon === "string" ? d.source.coupon : d.source.coupon?.id) === a.provider_ref))
        )?.kind : undefined,
        id: invoice.id, status: invoice.status, amountRemaining: invoice.amount_remaining, amountPaid: invoice.amount_paid,
        currency: invoice.currency, dueAt: invoice.due_date ?? invoice.status_transitions.finalized_at ?? invoice.created,
        paidAt: invoice.status_transitions.paid_at, periods, periodStart, periodEnd,
      });
    }
    if (!result.has_more) { complete = true; break; }
    startingAfter = result.data.at(-1)?.id;
    if (!startingAfter) break;
  }
  const item = subscription.items.data[0];
  const firstCharge = Date.parse(subscription.metadata.first_charge_at ?? "") / 1000;
  // Read Stripe's response clock, avoiding host clock skew around collection dates.
  const responseDate = subscription.lastResponse?.headers?.date;
  const now = responseDate ? Date.parse(responseDate) / 1000 : Date.now() / 1000;
  const evidence = {
    status: subscription.status, paused: Boolean(subscription.pause_collection), cancelAtPeriodEnd: subscription.cancel_at_period_end,
    periodStart: item?.current_period_start ?? null, periodEnd: item?.current_period_end ?? null,
    interval: item?.price.recurring?.interval,
    firstChargeAt: Number.isFinite(firstCharge) ? firstCharge : subscription.billing_cycle_anchor > now ? subscription.billing_cycle_anchor : null,
    startedAt: subscription.start_date,
    endedAt: subscription.ended_at,
    freeUntil: subscription.metadata.opening_period_full === "true" ? null
      : subscription.metadata.opening_period_waived === "true" && Number.isFinite(firstCharge) ? firstCharge : subscription.trial_end,
  };
  const completeHistory = complete && completeLines && subscription.items.data.length === 1 && !subscription.items.has_more;
  const result = month ? checkSubscriptionBillingMonth(evidence, invoices, completeHistory, now, month.value, month.timeZone)
    : checkSubscriptionBilling(evidence, invoices, completeHistory, now);
  const opening = adjustments.find(a => a.target === "opening" && ["scheduled", "applied"].includes(a.status) && a.id === subscription.metadata.cycle_adjustment_id && a.month === (month?.value ?? billingMonth(now * 1000, month?.timeZone ?? "UTC")));
  if (opening && result.group === "current" && !result.bills.length && subscription.metadata.opening_period_waived === "true") return { ...result, label: "Waived", explanation: "This opening month was waived by the class director. Regular monthly payments continue afterward." };
  return result;
}
