import "server-only";
import type Stripe from "stripe";
import { invoiceBillingCoverage } from "./invoice-coverage";
import { paymentResolution, reportedPaymentFailure, type PaymentAttempt, type PaymentBill } from "./payment-history";
import type { CycleAdjustmentRecord } from "./cycle-adjustment";

const iso = (n: number) => new Date(n * 1000).toISOString();
export function paymentHistoryBill(invoice: Stripe.Invoice, adjustments: CycleAdjustmentRecord[], refundedCents = 0, lastReminderAt: string | null = null): PaymentBill {
  const coverage = invoiceBillingCoverage(invoice);
  const adjustment = adjustments.find(a => a.status === "applied" && a.stripe_invoice_id === invoice.id && a.kind !== "tuition");
  const creditedCents = invoice.pre_payment_credit_notes_amount || 0;
  const waivedByTuition = invoice.status === "paid" && invoice.amount_paid === 0 && creditedCents >= invoice.total && adjustments.some(a => {
    const change = a.tuition_change;
    return a.status === "applied" && a.kind === "tuition" && change && typeof change === "object" && !Array.isArray(change)
      && change.desiredCents === 0 && Array.isArray(change.credits) && change.credits.some(c => c && typeof c === "object" && !Array.isArray(c) && c.invoiceId === invoice.id);
  });
  return { id: invoice.id, number: invoice.number, status: invoice.status || "unknown", currency: invoice.currency,
    totalCents: invoice.total - creditedCents, paidCents: invoice.amount_paid, remainingCents: invoice.amount_remaining,
    createdAt: iso(invoice.created), dueAt: invoice.due_date ? iso(invoice.due_date) : invoice.status_transitions.finalized_at ? iso(invoice.status_transitions.finalized_at) : null,
    paidAt: invoice.status_transitions.paid_at ? iso(invoice.status_transitions.paid_at) : null,
    periods: coverage.complete ? coverage.periods.map(p => ({ start: iso(p.start), end: iso(p.end) })) : [], coverageVerified: coverage.complete && coverage.periods.length > 0,
    settlement: waivedByTuition ? "waiver" : invoice.status === "paid" && adjustment ? adjustment.kind === "external" ? "external" : adjustment.kind === "waiver" ? "waiver" : null : null,
    refundedCents, creditedCents, nextRetryAt: invoice.next_payment_attempt ? iso(invoice.next_payment_attempt) : null, lastReminderAt };
}

export async function paymentHistoryDetails(stripe: Stripe, invoice: Stripe.Invoice, bill: PaymentBill, options?: Stripe.RequestOptions) {
  const request = { ...options, timeout: 6000, maxNetworkRetries: 0 };
  const payments = await stripe.invoicePayments.list({ invoice: invoice.id, limit: 100, expand: ["data.payment.payment_intent"] }, request);
  const intents = [...new Map(payments.data.map(p => p.payment.payment_intent).filter((p): p is Stripe.PaymentIntent => Boolean(p && typeof p !== "string")).map(p => [p.id, p])).values()];
  const attempts: PaymentAttempt[] = [];
  let complete = !payments.has_more && !payments.data.some(p => typeof p.payment.payment_intent === "string");
  let refunded = 0;
  // Bound provider work; incomplete history is explicitly labelled in the UI.
  if (intents.length > 5) complete = false;
  for (const intent of intents.slice(0, 5)) {
    const charges = await stripe.charges.list({ payment_intent: intent.id, limit: 100 }, request);
    if (charges.has_more) complete = false;
    for (const charge of charges.data) {
      refunded += charge.amount_refunded;
      attempts.push({ id: charge.id, at: iso(charge.created), status: charge.status === "succeeded" ? "paid" : charge.status === "failed" ? "failed" : "pending",
        reason: charge.status === "failed" ? reportedPaymentFailure({ code: charge.failure_code, message: charge.failure_message, decline_code: charge.outcome?.reason }) : null });
    }
  }
  attempts.sort((a, b) => b.at.localeCompare(a.at));
  const latestIntent = intents.sort((a, b) => b.created - a.created)[0];
  const reason = reportedPaymentFailure(latestIntent?.last_payment_error) || attempts.find(a => a.status === "failed")?.reason || null;
  const processing = intents.some(i => ["processing", "requires_capture"].includes(i.status));
  const detailedBill = { ...bill, refundedCents: Math.max(bill.refundedCents, refunded),
    settlement: invoice.status === "paid" && payments.data.some(p => p.status === "paid") && payments.data.filter(p => p.status === "paid").every(p => p.payment.type === "payment_record") ? "external" as const : bill.settlement };
  return { bill: detailedBill, attempts, attemptsComplete: complete, reason, processing, instruction: paymentResolution(detailedBill, reason, processing) };
}
