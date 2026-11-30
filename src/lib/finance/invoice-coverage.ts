import type Stripe from "stripe";

/** The bridge's positive one-off line carries its exact, shorter tuition dates. */
export function invoiceBillingCoverage(invoice: Stripe.Invoice) {
  const metadata = invoice.parent?.subscription_details?.metadata;
  if (metadata?.calendar_alignment === "v1" && metadata.calendar_alignment_phase === "bridge") {
    const start = Number(metadata.calendar_alignment_bridge_start);
    const end = Number(metadata.calendar_alignment_bridge_end);
    const valid = Number.isFinite(start) && Number.isFinite(end) && start > 0 && end > start && end - start < 32 * 86400;
    const lines = valid ? invoice.lines.data.filter(line => line.amount > 0 && line.parent?.type === "invoice_item_details" && line.period.start === start && line.period.end === end) : [];
    return { periods: lines.map(line => line.period), complete: lines.length === 1 && !invoice.lines.has_more };
  }
  return { periods: invoice.lines.data.filter(line => line.parent?.type === "subscription_item_details").map(line => line.period), complete: !invoice.lines.has_more };
}
