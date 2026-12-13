// Shared, non-sensitive preview contract. Never accept recipients, amounts or
// payment URLs from the browser when sending a reminder.
export type PaymentReminder = {
  kind?: "invoice" | "enrollment"; requestId?: string; enrollmentUrl?: string;
  invoiceId: string; studentId: string; studentName: string;
  recipientId: string | null; recipientName: string; email: string | null;
  amountCents: number; currency: string; periodStart: string; periodEnd: string; dueAt: string;
  subject: string; message: string; fingerprint: string;
  eligible: boolean; unavailableReason: string | null;
  attemptedAt: string | null; sentAt: string | null; nextEligibleAt: string | null;
};
export type PaymentStanding = {
  subscription?: { id: string; status: string; cancelAtPeriodEnd: boolean; paused: boolean; periodStart?: string | null; periodEnd?: string | null };
  adjustments?: Array<{ month: string; kind: "waiver" | "external"; status: string }>;
  check: import("./billing-check").BillingCheck;
  invoices: Array<{ id: string; failure: string | null; nextRetryAt: string | null }>;
  lastPaid: { at: string; amountCents: number; currency: string; periodStart: string; periodEnd: string } | null;
};
export function paymentPeriod(start: string, end: string, timeZone: string) {
  const format = (value: number) => new Date(value).toLocaleDateString("en-CA", { timeZone, month: "short", day: "numeric", year: "numeric" });
  return `${format(Date.parse(start))} – ${format(Date.parse(end) - 1)}`;
}
export function stripeInvoiceUrl(value: string | null | undefined) {
  try { const url = new URL(value || ""); return url.protocol === "https:" && url.hostname === "invoice.stripe.com" && !url.username && !url.password ? url.href : null; } catch { return null; }
}
export function reminderCooldown(attemptedAt: string | null, now = Date.now()) {
  if (!attemptedAt) return null;
  const next = Date.parse(attemptedAt) + 86_400_000;
  return next > now ? new Date(next).toISOString() : null;
}
