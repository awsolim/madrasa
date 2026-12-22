import type Stripe from "stripe";
import { readOpeningTuitionMetadata, type OpeningTuitionMonth } from "./opening-tuition";
import { billingMonthBounds } from "./billing-month";

type InvoiceCoverage = { periods: Array<{ start: number; end: number }>; complete: boolean; openingAllocations?: OpeningTuitionMonth[] };

/** The zero-price bridge item has a natural month end, but its phase ends sooner. */
export function subscriptionBillingPeriod(subscription: Stripe.Subscription) {
  const item = subscription.items.data[0];
  const period = { start: item?.current_period_start ?? null, end: item?.current_period_end ?? null };
  const metadata = subscription.metadata;
  const bridgeStart = Number(metadata?.calendar_alignment_bridge_start);
  const bridgeEnd = Number(metadata?.calendar_alignment_bridge_end);
  if (subscription.schedule && subscription.items.data.length === 1 && !subscription.items.has_more
    && metadata?.calendar_alignment === "v1" && metadata.calendar_alignment_phase === "bridge"
    && item.price.unit_amount === 0 && item.price.recurring?.interval === "month"
    && period.start === bridgeStart && Number.isSafeInteger(bridgeEnd) && bridgeEnd > bridgeStart
    && period.end !== null && bridgeEnd < period.end && bridgeEnd - bridgeStart < 32 * 86400) {
    return { start: bridgeStart, end: bridgeEnd };
  }
  return period;
}

/** The bridge's positive one-off line carries its exact, shorter tuition dates. */
export function invoiceBillingCoverage(invoice: Stripe.Invoice, timeZone?: string): InvoiceCoverage {
  // The reviewed October correction used a one-time invoice item. Its Stripe
  // line period is the creation instant; the explicit correction key is the
  // coverage evidence. Never infer tuition dates from free-form descriptions.
  const correction = invoice.metadata;
  const subscriptionOwner = invoice.parent?.subscription_details?.metadata;
  if (correction?.billing_correction_key === "assiddiq_october_2026_calendar_month") {
    const lines = invoice.lines.data;
    const valid = invoice.billing_reason === "manual" && !invoice.lines.has_more && lines.length === 1
      && lines[0].parent?.type === "invoice_item_details" && invoice.total > 0 && lines[0].amount === invoice.total
      && Boolean(correction.program_id && correction.student_profile_id)
      && correction.program_id === subscriptionOwner?.program_id && correction.student_profile_id === subscriptionOwner?.student_profile_id;
    // This one-time Assiddiq correction predates period metadata. Its reviewed
    // class timezone was America/Resolute; newer callers pass the class timezone.
    const bounds = billingMonthBounds("2026-10", timeZone || "America/Resolute");
    return valid ? { periods: [{ start: bounds.start, end: bounds.end }], complete: true } : { periods: [], complete: false };
  }
  if (invoice.metadata?.month_tuition_change_id) {
    const start = Number(invoice.metadata.tuition_start), end = Number(invoice.metadata.tuition_end);
    const lines = invoice.lines.data;
    const valid = !invoice.lines.has_more && Number.isFinite(start) && start > 0 && end > start && end-start <= 32*86400
      && lines.length === 1 && lines[0].parent?.type === "invoice_item_details" && lines[0].period.start === start && lines[0].period.end === end && lines[0].amount === invoice.total && invoice.total > 0;
    return valid ? { periods: [{start,end}], complete: true } : { periods: [], complete: false };
  }
  const metadata = invoice.parent?.subscription_details?.metadata;
  if (metadata?.opening_tuition && invoice.billing_reason === "subscription_create") {
    const months = readOpeningTuitionMetadata(metadata.opening_tuition);
    const due = months?.filter(month => month.settlement === "due") ?? [];
    const lines = invoice.lines.data.filter(line => line.parent?.type === "invoice_item_details");
    const matches = months && !invoice.lines.has_more && lines.length === due.length
      && invoice.total === due.reduce((sum, month) => sum + month.amountCents, 0)
      && lines.reduce((sum, line) => sum + line.amount, 0) === due.reduce((sum, month) => sum + month.amountCents, 0)
      && [...lines.map(l => l.amount)].sort((a,b)=>a-b).every((amount,i)=>amount === [...due.map(m=>m.amountCents)].sort((a,b)=>a-b)[i]);
    return matches ? { periods: months.map(({start,end})=>({start,end})), complete: true, openingAllocations: months } : { periods: [], complete: false };
  }
  // The 2nd–5th opening invoice collects full tuition as a one-time item.
  // Its recurring item is deferred, so its zero trial line alone isn't payment
  // evidence. Require the matching positive charge before using tuition dates.
  if (metadata?.opening_period_full === "true" && invoice.billing_reason === "subscription_create") {
    const start = Number(metadata.opening_period_start);
    const end = Number(metadata.opening_period_end);
    const amount = Number(metadata.opening_period_amount_cents);
    const valid = Number.isFinite(start) && Number.isFinite(end) && start > 0 && end > start && end - start < 32 * 86400 && amount > 0;
    const lines = valid ? invoice.lines.data.filter(line => line.amount === amount && line.parent?.type === "invoice_item_details") : [];
    return { periods: lines.length === 1 ? [{ start, end }] : [], complete: lines.length === 1 && !invoice.lines.has_more };
  }
  if (metadata?.calendar_alignment === "v1" && metadata.calendar_alignment_phase === "bridge") {
    const start = Number(metadata.calendar_alignment_bridge_start);
    const end = Number(metadata.calendar_alignment_bridge_end);
    const valid = Number.isFinite(start) && Number.isFinite(end) && start > 0 && end > start && end - start < 32 * 86400;
    const lines = valid ? invoice.lines.data.filter(line => line.amount > 0 && line.parent?.type === "invoice_item_details" && line.period.start === start && line.period.end === end) : [];
    return { periods: lines.map(line => line.period), complete: lines.length === 1 && !invoice.lines.has_more };
  }
  return { periods: invoice.lines.data.filter(line => line.parent?.type === "subscription_item_details").map(line => line.period), complete: !invoice.lines.has_more };
}
