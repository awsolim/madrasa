import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";
import { createHash } from "node:crypto";
import type { Database } from "@/lib/supabase/types";
import { getStripe, shouldUseStripeConnect } from "@/lib/stripe/server";
import { checkStripeBilling } from "./check-stripe-billing";
import { readCycleAdjustments } from "./cycle-adjustment-server";
import { mergeBillingMonthChecks } from "./billing-month";
import { invoiceBillingCoverage, subscriptionBillingPeriod } from "./invoice-coverage";
import { paymentPeriod, reminderCooldown, stripeInvoiceUrl, type PaymentStanding, type PaymentReminder } from "./payment-reminder";

type DB = SupabaseClient<Database>;
const iso = (n: number) => new Date(n * 1000).toISOString();

// Only call after finance authorization. All Stripe IDs originate in this
// student's class records, never from a browser-supplied invoice/customer ID.
export async function loadPaymentStanding(db: DB, programId: string, studentId: string, month?: { value: string; timeZone: string }, details = true, deadline = Date.now() + 25_000) {
  const [subscriptions, terms, adjustments] = await Promise.all([
    db.from("program_subscriptions").select("stripe_subscription_id, stripe_account_id").eq("program_id", programId).eq("student_profile_id", studentId).limit(11),
    db.from("program_payment_terms").select("stripe_subscription_id").eq("program_id", programId).eq("student_profile_id", studentId).limit(51),
    readCycleAdjustments(db, programId, studentId),
  ]);
  if (subscriptions.error || terms.error || subscriptions.data.length > 10 || terms.data.length > 50) throw new Error("Could not verify this student's billing records.");
  const account = subscriptions.data.find(s => s.stripe_account_id)?.stripe_account_id;
  const ids = [...new Set([...subscriptions.data, ...terms.data].map(s => s.stripe_subscription_id).filter((v): v is string => Boolean(v)))];
  if (ids.length > 10) throw new Error("Billing history needs staff review.");
  if (shouldUseStripeConnect() && ids.length && !account) throw new Error("Missing billing account.");
  const options = shouldUseStripeConnect() && account ? { stripeAccount: account } : undefined;
  const stripe = ids.length ? getStripe() : null;
  const invoices = new Map<string, Stripe.Invoice>();
  const checks = [];
  let currentSubscription: PaymentStanding["subscription"];
  const currentId = subscriptions.data[0]?.stripe_subscription_id;
  for (const subscription of ids) checks.push(await checkStripeBilling(stripe!, subscription, options, deadline, month, batch => batch.forEach(invoice => invoices.set(invoice.id, invoice)), adjustments, live => {
    if (live.id === currentId) {
      const period = subscriptionBillingPeriod(live);
      currentSubscription = { id: live.id, status: live.status, cancelAtPeriodEnd: live.cancel_at_period_end, paused: Boolean(live.pause_collection),
        periodStart: period.start ? iso(period.start) : null, periodEnd: period.end ? iso(period.end) : null };
    }
  }));
  const check = checks.length ? mergeBillingMonthChecks(checks) : null;
  const invoiceDetails: PaymentStanding["invoices"] = [];
  if (details && stripe && check) for (const bill of check.bills.slice(0, 10)) {
    const invoice = invoices.get(bill.id)!;
    let failure: string | null = null;
    try {
      const payments = await stripe.invoicePayments.list({ invoice: bill.id, limit: 10, expand: ["data.payment.payment_intent"] }, { ...options, timeout: 5000, maxNetworkRetries: 0 });
      const intents = payments.data.map(p => p.payment.payment_intent).filter((p): p is Stripe.PaymentIntent => Boolean(p && typeof p !== "string"));
      const intent = intents.sort((a, b) => b.created - a.created)[0];
      failure = intent?.last_payment_error?.message ?? null;
    } catch { /* No invented failure reason when Stripe cannot return it. */ }
    invoiceDetails.push({ id: bill.id, failure, nextRetryAt: invoice.next_payment_attempt ? iso(invoice.next_payment_attempt) : null });
  }
  const paid = [...invoices.values()].filter(i => i.status === "paid" && i.amount_paid > 0 && i.status_transitions.paid_at).sort((a, b) => b.status_transitions.paid_at! - a.status_transitions.paid_at!)[0];
  const coverage = paid ? invoiceBillingCoverage(paid) : null;
  const lastPaid = paid && coverage?.complete && coverage.periods.length ? {
    at: iso(paid.status_transitions.paid_at!), amountCents: paid.amount_paid, currency: paid.currency,
    periodStart: iso(Math.min(...coverage.periods.map(p => p.start))), periodEnd: iso(Math.max(...coverage.periods.map(p => p.end))),
  } : null;
  return { check, invoices, stripe, options, standing: check ? { check, subscription: currentSubscription, invoices: invoiceDetails, lastPaid, adjustments: adjustments.filter(a => a.kind !== "tuition" && ["scheduled", "processing", "review"].includes(a.status)).map(a => ({ month: a.month, kind: a.kind as "waiver" | "external", status: a.status })) } satisfies PaymentStanding : null };
}

export async function previewStudentReminders(db: DB, program: { id: string; title: string; mosque_id: string; schedule_timezone: string | null }, studentId: string, month?: string, deadline = Date.now() + 25_000) {
  const timeZone = program.schedule_timezone || "UTC";
  const loaded = await loadPaymentStanding(db, program.id, studentId, month ? { value: month, timeZone } : undefined, false, deadline);
  if (!loaded.check?.bills.length) return [];
  const [student, links, requests] = await Promise.all([
    db.from("profiles").select("id, full_name, email, account_type").eq("id", studentId).maybeSingle(),
    db.from("parent_child_links").select("parent_profile_id").eq("mosque_id", program.mosque_id).eq("child_profile_id", studentId),
    db.from("enrollment_requests").select("parent_profile_id").eq("program_id", program.id).eq("student_profile_id", studentId).not("admission_completed_at", "is", null).order("requested_at", { ascending: false }).limit(1),
  ]);
  if (student.error || links.error || requests.error || !student.data) throw new Error("Recipient could not be verified.");
  const parents = [...new Set(links.data.map(l => l.parent_profile_id))];
  const requestingParent = requests.data[0]?.parent_profile_id;
  const parentId = requestingParent && parents.includes(requestingParent) ? requestingParent : parents.length === 1 ? parents[0] : null;
  const payerId = parentId || (!parents.length && student.data.account_type !== "child" ? studentId : null);
  const payerResult = payerId ? await db.from("profiles").select("id, full_name, email").eq("id", payerId).maybeSingle() : null;
  if (payerResult?.error) throw new Error("Recipient could not be verified.");
  const payer = payerResult?.data;
  const preference = payer ? await db.from("notification_delivery_preferences").select("email_enabled").eq("profile_id", payer.id).eq("category", "billing_alerts").maybeSingle() : null;
  if (preference?.error) throw new Error("Email preferences could not be verified.");
  const logs = await db.from("invoice_payment_reminders").select("invoice_id, attempted_at, sent_at, status").eq("program_id", program.id).in("invoice_id", loaded.check.bills.map(b => b.id));
  if (logs.error) throw new Error("Payment reminders are not available yet. The reminder migration must be applied first.");
  const result: Array<{ preview: PaymentReminder; url: string }> = [];
  if (loaded.check.bills.length > 20) throw new Error("This student's invoice history needs individual review.");
  for (const bill of loaded.check.bills.slice(0, 20)) {
    if (Date.now() >= deadline) throw new Error("Invoice verification timed out. Refresh to try again.");
    // Refresh the private hosted URL and balance; never reuse an old stored URL.
    const invoice = await loaded.stripe!.invoices.retrieve(bill.id, {}, { ...loaded.options, timeout: 8000, maxNetworkRetries: 0 });
    if (invoice.status !== "open" || invoice.amount_remaining <= 0 || invoice.amount_remaining !== bill.amountCents) continue;
    const url = stripeInvoiceUrl(invoice.hosted_invoice_url);
    const payments = await loaded.stripe!.invoicePayments.list({ invoice: bill.id, limit: 100, expand: ["data.payment.payment_intent"] }, { ...loaded.options, timeout: 5000, maxNetworkRetries: 0 });
    const processing = payments.has_more || payments.data.some(p => {
      const intent = p.payment.payment_intent;
      return intent && (typeof intent === "string" || ["processing", "requires_capture", "succeeded"].includes(intent.status));
    });
    const log = logs.data.find(l => l.invoice_id === bill.id);
    const nextEligibleAt = reminderCooldown(log?.attempted_at ?? null);
    const email = payer?.email?.trim() || null;
    // A conflicting Stripe billing email needs human review rather than sending
    // a private invoice to a guessed parent in a multi-parent household.
    const mismatch = invoice.customer_email && email && invoice.customer_email.toLowerCase() !== email.toLowerCase();
    const unavailableReason = nextEligibleAt ? log?.status === "sent" ? "Reminder sent. Available again after 24 hours." : "A reminder was attempted. Check delivery before trying again after 24 hours."
      : processing ? "A payment may be processing. Check the invoice before sending."
      : !payer || !email ? "No verified payer email."
      : mismatch ? "Stripe's billing email differs. Verify the payer before sending."
      : preference?.data?.email_enabled === false ? "Payer has turned off billing emails."
      : !url ? "No Stripe payment page is available."
      : null;
    const amount = new Intl.NumberFormat("en-CA", { style: "currency", currency: bill.currency.toUpperCase() }).format(bill.amountCents / 100);
    const due = new Date(bill.dueAt).toLocaleDateString("en-CA", { timeZone, month: "short", day: "numeric", year: "numeric" });
    const subject = `Payment reminder · ${program.title}`;
    const message = `${student.data.full_name || "Student"} · ${program.title}\n${amount} outstanding.\n\nBilling period: ${paymentPeriod(bill.periodStart, bill.periodEnd, timeZone)}\nDue: ${due}\n\nUse Resolve payment to pay the existing invoice. Do not start another subscription.\n\nTo change the saved method: Classes → this class → Payments → Update payment method. Changing it does not pay the overdue bill. Contact the director if you need help.`;
    const fingerprint = createHash("sha256").update(JSON.stringify([bill.id, studentId, payer?.id, email, bill.amountCents, bill.currency, bill.periodStart, bill.periodEnd, bill.dueAt, subject, message])).digest("hex");
    result.push({ preview: { invoiceId: bill.id, studentId, studentName: student.data.full_name || "Student", recipientId: payer?.id ?? null, recipientName: payer?.full_name || "Payer", email,
      amountCents: bill.amountCents, currency: bill.currency, periodStart: bill.periodStart, periodEnd: bill.periodEnd, dueAt: bill.dueAt,
      subject, message, fingerprint, eligible: !unavailableReason, unavailableReason, attemptedAt: log?.attempted_at ?? null, sentAt: log?.sent_at ?? null, nextEligibleAt }, url: url || "" });
  }
  return result;
}
