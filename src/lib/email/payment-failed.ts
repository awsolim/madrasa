import "server-only";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { getStripe } from "@/lib/stripe/server";
import { familyStripeOptions, stripeId } from "@/lib/finance/family-payments";
import { stripeInvoiceUrl, paymentPeriod } from "@/lib/finance/payment-reminder";
import { invoiceBillingCoverage } from "@/lib/finance/invoice-coverage";
import { paymentFailureAdvice } from "@/lib/finance/payment-failure-advice";
import { sendEmail, renderEmailShell, escapeHtml, notificationPreferenceInstructionsHtml, notificationPreferenceInstructionsText } from "./resend";

export async function emailPayerPaymentFailure(db: SupabaseClient<Database>, invoice: Stripe.Invoice) {
  const subscriptionId = stripeId(invoice.parent?.subscription_details?.subscription);
  if (!subscriptionId) return;
  const row = await db.from("program_subscriptions").select("*").eq("stripe_subscription_id", subscriptionId).maybeSingle();
  if (row.error) throw row.error;
  if (!row.data?.program_id || !row.data.student_profile_id) return;
  const payerId = row.data.parent_profile_id || row.data.student_profile_id;
  const [payer, student, program, preference] = await Promise.all([
    db.from("profiles").select("email,account_type").eq("id", payerId).maybeSingle(),
    db.from("profiles").select("full_name").eq("id", row.data.student_profile_id).maybeSingle(),
    db.from("programs").select("title,schedule_timezone").eq("id", row.data.program_id).single(),
    db.from("notification_delivery_preferences").select("email_enabled").eq("profile_id", payerId).eq("category", "billing_alerts").maybeSingle(),
  ]);
  if (payer.error || student.error || program.error || preference.error) throw new Error("Could not verify failed-payment recipient.");
  if (!payer.data?.email || payer.data.account_type === "child" || preference.data?.email_enabled === false) return;
  // Refresh rather than emailing a signed but delayed event that is now paid.
  const live = await getStripe().invoices.retrieve(invoice.id, {}, familyStripeOptions(row.data));
  if (live.status !== "open" || live.amount_remaining <= 0 || stripeId(live.customer) !== row.data.stripe_customer_id) return;
  const url = stripeInvoiceUrl(live.hosted_invoice_url);
  let failureReason = paymentFailureAdvice();
  try {
    const payments = await getStripe().invoicePayments.list({ invoice: live.id, limit: 10, expand: ["data.payment.payment_intent"] }, familyStripeOptions(row.data));
    const intents = payments.data.map(p => p.payment.payment_intent).filter((p): p is Stripe.PaymentIntent => Boolean(p && typeof p !== "string"));
    const intent = intents.sort((a,b) => b.created-a.created)[0];
    if (intent && ["processing", "succeeded", "requires_capture"].includes(intent.status)) return;
    failureReason = paymentFailureAdvice(intent?.last_payment_error);
  } catch { /* Preserve the confirmed invoice failure without inventing a reason. */ }
  const amount = new Intl.NumberFormat("en-CA", { style: "currency", currency: live.currency.toUpperCase() }).format(live.amount_remaining / 100);
  const coverage = invoiceBillingCoverage(live);
  const timeZone = program.data.schedule_timezone || "UTC";
  const retryAt = live.next_payment_attempt ? new Date(live.next_payment_attempt * 1000) : null;
  const retryNotice = retryAt && retryAt.getTime() > Date.now()
    ? `Next automatic attempt: ${retryAt.toLocaleString("en-CA", { timeZone, month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })}. This will retry the same unpaid bill. You can also pay it now using the payment instructions below.`
    : "A next automatic retry date is not currently available. Please settle the outstanding balance using the payment instructions below.";
  const period = coverage.complete && coverage.periods.length ? paymentPeriod(new Date(Math.min(...coverage.periods.map(p => p.start)) * 1000).toISOString(), new Date(Math.max(...coverage.periods.map(p => p.end)) * 1000).toISOString(), timeZone) : null;
  const message = `We couldn’t collect ${amount} for ${student.data?.full_name || "the student"} in ${program.data.title}.${period ? `\nBilling period: ${period}.` : ""}\n\n${failureReason}\n\n${retryNotice}\n\n${url ? "Use Pay outstanding balance below to settle the existing invoice." : "Open the class in Madrasa and choose Payments to review the unpaid invoice."}\n\nTo replace a saved card or a disconnected Link payment method, open Madrasa → Classes → this class → Payments → Update payment method for this student. Updating the saved method does not itself settle an unpaid invoice.\n\nPlease do not apply again or start another subscription. Contact the class director if you need help.`;
  await sendEmail({ to: payer.data.email, subject: `Payment needs attention: ${program.data.title}`, html: renderEmailShell({ title: "Payment needs attention", eyebrow: program.data.title, body: `<p style="white-space:pre-line">${escapeHtml(message)}</p>${notificationPreferenceInstructionsHtml}`, ...(url ? { action: { label: "Pay outstanding balance", href: url } } : {}) }), text: `${message}${url ? `\n\nPay outstanding balance: ${url}` : ""}\n\n${notificationPreferenceInstructionsText}`, idempotencyKey: `payer-invoice-failed:${invoice.id}:${invoice.attempt_count}:${payerId}`, timeoutMs: 8000 });
}
