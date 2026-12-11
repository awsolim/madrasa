import "server-only";
import { createHash } from "node:crypto";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import type { CycleAdjustmentChoice, CycleAdjustmentRecord } from "./cycle-adjustment";
import { getStripe, shouldUseStripeConnect } from "@/lib/stripe/server";
import { billingMonth, billingMonthBounds } from "./billing-month";
import { invoiceBillingCoverage } from "./invoice-coverage";

type DB = SupabaseClient<Database>;
const iso = (n: number) => new Date(n * 1000).toISOString();
const idOf = (ref: string | { id: string } | null | undefined) => typeof ref === "string" ? ref : ref?.id ?? null;
const quote = (choice: Omit<CycleAdjustmentChoice, "fingerprint">): CycleAdjustmentChoice => ({ ...choice, fingerprint: createHash("sha256").update(JSON.stringify(choice)).digest("hex") });
export const adjustmentOptions = (account: string | null): Stripe.RequestOptions => {
  if (shouldUseStripeConnect() && !account) throw new Error("The class billing account could not be verified.");
  return { ...(shouldUseStripeConnect() && account ? { stripeAccount: account } : {}), timeout: 8000, maxNetworkRetries: 0 };
};

export async function readCycleAdjustments(db: DB, programId: string, studentId?: string) {
  let query = db.from("program_cycle_adjustments").select("*").eq("program_id", programId);
  if (studentId) query = query.eq("student_profile_id", studentId);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(1001);
  // During deployment before the migration, no exceptions can have been created.
  if (error && ["42P01", "PGRST205"].includes(error.code)) return [];
  if (error || (data?.length ?? 0) > 1000) throw new Error("Payment exceptions could not be verified.");
  return data ?? [];
}

export async function openingCycleAdjustment(db: DB, programId: string, studentId: string, requestId: string, timeZone: string) {
  const records = await readCycleAdjustments(db, programId, studentId);
  const month = billingMonth(Date.now(), timeZone);
  const record = records.find(r => r.target === "opening" && r.enrollment_request_id === requestId && r.month === month);
  if (record?.status === "processing" || record?.status === "review") throw new Error("A payment exception is being checked. Please try again after the class director confirms it.");
  return record?.status === "scheduled" ? record : null;
}

export async function completeOpeningCycleAdjustment(db: DB, session: Stripe.Checkout.Session, accountId: string | undefined) {
  const adjustmentId = session.metadata?.cycle_adjustment_id;
  if (!adjustmentId) return;
  const { data: record, error } = await db.from("program_cycle_adjustments").select("*").eq("id", adjustmentId).single();
  if (error || !record || record.target !== "opening" || record.kind !== "waiver" || record.program_id !== session.metadata?.program_id || record.student_profile_id !== session.metadata?.student_profile_id || record.enrollment_request_id !== session.metadata?.enrollment_request_id || (shouldUseStripeConnect() && record.stripe_account_id !== accountId) || session.amount_total !== 0 || !idOf(session.subscription)) throw new Error("Opening-month waiver could not be verified.");
  if (record.status === "applied") {
    if (record.stripe_subscription_id !== idOf(session.subscription)) throw new Error("This opening-month exception has already been used for a different subscription.");
    return;
  }
  if (record.status !== "scheduled") throw new Error("Opening-month exception is not ready.");
  const result = await db.from("program_cycle_adjustments").update({ status: "applied", stripe_subscription_id: idOf(session.subscription), applied_at: new Date().toISOString() }).eq("id", record.id).eq("status", "scheduled");
  if (result.error) throw result.error;
}

export async function assertNoPaymentInFlight(stripe: Stripe, invoiceId: string, options: Stripe.RequestOptions) {
  const payments = await stripe.invoicePayments.list({ invoice: invoiceId, limit: 100, expand: ["data.payment.payment_intent"] }, options);
  if (payments.has_more || payments.data.some(payment => {
    const intent = payment.payment.payment_intent;
    return intent && (typeof intent === "string" || !["requires_payment_method", "canceled"].includes(intent.status));
  })) throw new Error("A payment may be processing or awaiting confirmation. Check it before adjusting this bill.");
}

async function externalReceipt(stripe: Stripe, invoice: Stripe.Invoice, amount: number, options: Stripe.RequestOptions) {
  if (invoice.status !== "paid" || invoice.amount_remaining !== 0 || invoice.amount_paid !== amount) return null;
  const payments = await stripe.invoicePayments.list({ invoice: invoice.id, limit: 100 }, options);
  const settled = payments.data.filter(p => p.status === "paid");
  if (payments.has_more || !settled.length || settled.some(p => p.payment.type !== "payment_record") || settled.reduce((sum,p) => sum + (p.amount_paid ?? 0), 0) !== amount) return null;
  return settled[0].id;
}

export async function previewCycleAdjustments(db: DB, programId: string, studentId: string, requestId?: string) {
  const [programResult, subscriptionResult, termsResult, previous] = await Promise.all([
    db.from("programs").select("id,title,mosque_id,schedule_timezone,monthly_billing_anchor,publication_status,lifecycle_status,lifecycle_operation_id,access_ends_at").eq("id", programId).single(),
    db.from("program_subscriptions").select("*").eq("program_id", programId).eq("student_profile_id", studentId).maybeSingle(),
    db.from("program_payment_terms").select("*").eq("program_id", programId).eq("student_profile_id", studentId).limit(51),
    readCycleAdjustments(db, programId, studentId),
  ]);
  if (programResult.error || subscriptionResult.error || termsResult.error || termsResult.data.length > 50) throw new Error("Billing records could not be loaded.");
  if (previous.some(row => row.kind === "tuition" && ["processing", "review"].includes(row.status))) throw new Error("A tuition change is being checked. Reopen Adjust month to finish it first.");
  const program = programResult.data, local = subscriptionResult.data;
  if (program.lifecycle_operation_id || program.access_ends_at || program.publication_status === "archived" || ["paused", "cancelled", "completed", "archived"].includes(program.lifecycle_status)) throw new Error("This class is not available for payment adjustments.");
  const timeZone = program.schedule_timezone || "UTC";
  const choices: CycleAdjustmentChoice[] = [], warnings: string[] = [];
  const stripe = getStripe();
  const ids = [...new Set([local?.stripe_subscription_id, ...termsResult.data.map(t => t.stripe_subscription_id)].filter((id): id is string => Boolean(id)))];
  if (ids.length > 10) throw new Error("This billing history needs individual review.");
  const options = ids.length ? adjustmentOptions(local?.stripe_account_id ?? null) : undefined;
  for (const subscriptionId of ids) {
    const invoices = await stripe.invoices.list({ subscription: subscriptionId, status: "open", limit: 100 }, options);
    if (invoices.has_more) throw new Error("Too many open invoices. Review the billing account first.");
    for (const invoice of invoices.data) {
      if (invoice.amount_remaining <= 0) continue;
      const coverage = invoiceBillingCoverage(invoice);
      if (!coverage.complete || coverage.periods.length !== 1 || invoice.amount_paid > 0) { warnings.push("A complex or partially paid bill needs individual review."); continue; }
      const range = coverage.periods[0];
      if (range.end - range.start > 32 * 86400) continue;
      try { await assertNoPaymentInFlight(stripe, invoice.id, options!); } catch (error) { warnings.push((error as Error).message); continue; }
      choices.push(quote({ key: `invoice:${invoice.id}`, target: "invoice", month: billingMonth(range.start * 1000, timeZone), amountCents: invoice.amount_remaining, currency: invoice.currency, periodStart: iso(range.start), periodEnd: iso(range.end), subscriptionId, invoiceId: invoice.id, requestId: null }));
    }
  }
  if (local?.stripe_subscription_id && program.monthly_billing_anchor === "first_of_month") {
    const sub = await stripe.subscriptions.retrieve(local.stripe_subscription_id, {}, options);
    const item = sub.items.data[0];
    if (["active", "trialing"].includes(sub.status) && !sub.cancel_at_period_end && !sub.cancel_at && !sub.schedule && !sub.pause_collection && !sub.pending_update && !sub.discounts.length && sub.items.data.length === 1 && !sub.items.has_more && item.price.recurring?.interval === "month" && item.price.recurring.interval_count === 1) {
      const preview = await stripe.invoices.createPreview({ subscription: sub.id }, options);
      const lines = preview.lines.data;
      const range = lines[0]?.period;
      // A once-only coupon is only offered for a plain, full monthly invoice.
      // Never mask other fees, prorations, credit balances or an existing discount.
      const startsOnFirst = range && Number(new Intl.DateTimeFormat("en-US", { timeZone, day: "numeric" }).format(new Date(range.start * 1000))) === 1;
      if (startsOnFirst && range.start > Date.now() / 1000 + 300 && !preview.lines.has_more && lines.length === 1 && lines[0].parent?.type === "subscription_item_details" && !lines[0].parent.subscription_item_details?.proration && range?.start === item.current_period_end && range.end - range.start >= 27 * 86400 && preview.amount_due > 0 && preview.amount_due === preview.total && preview.total === lines[0].amount && !preview.discounts.length && !preview.starting_balance && !preview.total_taxes?.length) {
        choices.push(quote({ key: `next:${sub.id}:${range.start}`, target: "next", month: billingMonth(range.start * 1000, timeZone), amountCents: preview.amount_due, currency: preview.currency, periodStart: iso(range.start), periodEnd: iso(range.end), subscriptionId: sub.id, invoiceId: null, requestId: null }));
      }
    }
  }
  if (requestId && !ids.length && program.monthly_billing_anchor === "first_of_month") {
    const { data: request, error } = await db.from("enrollment_requests").select("*").eq("id", requestId).eq("program_id", programId).eq("student_profile_id", studentId).single();
    if (error) throw new Error("Application could not be verified.");
    const terms = termsResult.data.find(t => t.id === request.payment_terms_id);
    if (terms?.opening_tuition) warnings.push("First-month tuition was set during approval. Undo approval to change that decision.");
    if (request.status === "approved" && !request.admission_completed_at && terms?.payment_type === "monthly" && !terms.opening_tuition && terms.amount_cents && terms.amount_cents > 0) {
      const month = billingMonth(Date.now(), timeZone), bounds = billingMonthBounds(month, timeZone);
      choices.push(quote({ key: `opening:${request.id}:${month}`, target: "opening", month, amountCents: terms.amount_cents, currency: terms.currency || "cad", periodStart: iso(bounds.start), periodEnd: iso(bounds.end), subscriptionId: null, invoiceId: null, requestId: request.id }));
    }
  }
  const mosque = await db.from("mosques").select("stripe_account_id").eq("id", program.mosque_id).single();
  if (mosque.error) throw new Error("Class billing account unavailable.");
  return { choices: choices.filter(choice => !previous.some(p => p.target_key === choice.key)), warnings, previous: previous.filter(row => row.kind !== "tuition"), accountId: local?.stripe_account_id ?? mosque.data.stripe_account_id, program };
}

export async function applyCycleAdjustment(db: DB, record: CycleAdjustmentRecord) {
  if (record.kind === "tuition" || record.target === "month") throw new Error("Reopen Adjust month to complete this tuition change.");
  const claimed = await db.rpc("claim_cycle_adjustment", { p_id: record.id });
  if (claimed.error || !claimed.data) throw new Error("This change is already processing. Wait a minute, then reopen to check its status.");
  const stripe = getStripe(), options = adjustmentOptions(record.stripe_account_id);
  const key = (step: string) => ({ ...options, idempotencyKey: `cycle:${record.id}:${step}` });
  let providerRef = record.provider_ref;
  if (record.target === "invoice") {
    const invoice = await stripe.invoices.retrieve(record.stripe_invoice_id!, {}, options);
    if (idOf(invoice.parent?.subscription_details?.subscription) !== record.stripe_subscription_id) throw new Error("Invoice ownership changed. No change was made.");
    // Recovery of a previously successful credit-note request is safe even
    // after Stripe's 24-hour idempotency window has expired.
    const notes = record.kind === "waiver" ? await stripe.creditNotes.list({ invoice: invoice.id, limit: 100 }, options) : null;
    if (notes?.has_more) throw new Error("Credit-note history needs review.");
    const existing = notes?.data.find(note => note.metadata?.cycle_adjustment_id === record.id && note.status === "issued");
    const receipt = record.kind === "external" ? await externalReceipt(stripe, invoice, record.amount_cents, options) : null;
    if (receipt) providerRef = receipt;
    else if (existing && existing.amount === record.amount_cents && invoice.status === "paid" && invoice.amount_remaining === 0) providerRef = existing.id;
    else {
      if (invoice.status !== "open" || invoice.amount_remaining !== record.amount_cents || invoice.amount_paid > 0) throw new Error("This invoice changed or was paid. Recheck its status before making another change.");
      await assertNoPaymentInFlight(stripe, invoice.id, options);
      if (record.kind === "external") {
        const settled = await stripe.invoices.pay(invoice.id, { paid_out_of_band: true }, key("external"));
        const receipt = await externalReceipt(stripe, settled, record.amount_cents, options);
        if (!receipt) throw new Error("Stripe has not confirmed an external receipt. Reopen to check the bill before retrying.");
        providerRef = receipt;
      } else {
        const credit = await stripe.creditNotes.create({ invoice: invoice.id, amount: record.amount_cents, reason: "order_change", memo: record.reason, metadata: { cycle_adjustment_id: record.id } }, key("credit"));
        providerRef = credit.id;
        const settled = await stripe.invoices.retrieve(invoice.id, {}, options);
        if (settled.status !== "paid" || settled.amount_remaining !== 0) throw new Error("The waiver has not fully settled the bill. Review it before retrying.");
      }
    }
  } else if (record.target === "next") {
    const sub = await stripe.subscriptions.retrieve(record.stripe_subscription_id!, { expand: ["discounts.source.coupon"] }, options);
    const couponId = `madrasa_cycle_${record.id}`;
    const own = sub.discounts.some(d => typeof d !== "string" && idOf(d.source.coupon) === couponId);
    if (!own) {
      const history = await stripe.invoices.list({ subscription: sub.id, limit: 100, expand: ["data.discounts.source.coupon"] }, options);
      const consumed = history.data.find(invoice => invoice.discounts.some(d => typeof d !== "string" && idOf(d.source.coupon) === couponId));
      if (consumed) {
        const coverage = invoiceBillingCoverage(consumed);
        const correct = consumed.status === "paid" && consumed.total === 0 && consumed.amount_paid === 0 && coverage.complete && coverage.periods.length === 1 && coverage.periods[0].start * 1000 === Date.parse(record.period_start) && coverage.periods[0].end * 1000 === Date.parse(record.period_end);
        if (!correct) throw new Error("The one-time discount was used on a different or unfinished bill. Review the billing account before changing anything.");
        const result = await db.from("program_cycle_adjustments").update({ provider_ref: couponId, stripe_invoice_id: consumed.id, status: "applied", applied_at: new Date().toISOString(), lease_until: null }).eq("id", record.id);
        if (result.error) throw result.error;
        return;
      }
      if (sub.schedule || sub.cancel_at_period_end || sub.cancel_at || sub.pending_update || sub.pause_collection || sub.discounts.length || !["active", "trialing"].includes(sub.status)) throw new Error("The subscription changed. Reopen the payment preview.");
      const preview = await stripe.invoices.createPreview({ subscription: sub.id }, options);
      const line = preview.lines.data[0];
      if (preview.lines.has_more || preview.lines.data.length !== 1 || line.period.start <= Date.now() / 1000 + 300 || line.period.start * 1000 !== Date.parse(record.period_start) || line.period.end * 1000 !== Date.parse(record.period_end) || preview.amount_due !== record.amount_cents || preview.total !== record.amount_cents || preview.starting_balance || preview.total_taxes?.length) throw new Error("The next payment changed or is about to collect. Reopen the payment preview.");
      let coupon;
      try { coupon = await stripe.coupons.retrieve(couponId, {}, options); } catch (error) { if ((error as { code?: string }).code !== "resource_missing") throw error; }
      if (coupon && (coupon.deleted || coupon.percent_off !== 100 || coupon.duration !== "once" || coupon.metadata?.cycle_adjustment_id !== record.id || coupon.times_redeemed > 0)) throw new Error("The one-time discount needs review before it can be reused.");
      if (!coupon) await stripe.coupons.create({ id: couponId, duration: "once", percent_off: 100, max_redemptions: 1, name: `${record.month} tuition waiver`, metadata: { cycle_adjustment_id: record.id } }, key("coupon"));
      await stripe.subscriptions.update(sub.id, { discounts: [{ coupon: couponId }], proration_behavior: "none" }, key("discount"));
    }
    providerRef = couponId;
  } else {
    // Opening waivers are consumed only by the family's normal Checkout flow.
    // Expire any already-open Checkout, so its old amount cannot still be paid.
    const request = await db.from("enrollment_requests").select("status,admission_completed_at,payment_terms_id").eq("id", record.enrollment_request_id!).eq("program_id", record.program_id).eq("student_profile_id", record.student_profile_id).single();
    if (request.error || request.data.status !== "approved" || request.data.admission_completed_at) throw new Error("This application changed. Refresh enrollment before changing anything.");
    const { data: local, error } = await db.from("program_subscriptions").select("stripe_checkout_session_id,stripe_subscription_id").eq("program_id", record.program_id).eq("student_profile_id", record.student_profile_id).maybeSingle();
    if (error) throw error;
    if (local?.stripe_subscription_id) throw new Error("A subscription already exists. Adjust its issued bill instead.");
    if (local?.stripe_checkout_session_id) {
      const session = await stripe.checkout.sessions.retrieve(local.stripe_checkout_session_id, {}, options);
      if (session.status === "complete") throw new Error("Checkout was just completed. Refresh enrollment before changing anything.");
      if (session.status === "open") await stripe.checkout.sessions.expire(session.id, {}, key("expire"));
    }
    // Older attempts can still have valid hosted links even after a newer
    // attempt replaced the locally stored session ID. Expire every matching
    // open attempt; fail closed if the bounded account history is truncated.
    const attempts: Stripe.Checkout.Session[] = [];
    let after: string | undefined;
    let complete = false;
    for (let page = 0; page < 5; page++) {
      const batch = await stripe.checkout.sessions.list({ created: { gte: Math.floor(Date.now() / 1000) - 86400 }, limit: 100, ...(after ? { starting_after: after } : {}) }, options);
      attempts.push(...batch.data.filter(s => s.metadata?.enrollment_request_id === record.enrollment_request_id && s.metadata?.program_id === record.program_id && s.metadata?.student_profile_id === record.student_profile_id));
      if (!batch.has_more) { complete = true; break; }
      after = batch.data.at(-1)?.id;
    }
    if (!complete) throw new Error("Checkout history needs individual review before this opening fee can be waived.");
    if (attempts.some(s => s.status === "complete")) throw new Error("A Checkout was completed. Refresh enrollment before changing anything.");
    for (const session of attempts.filter(s => s.status === "open" && s.id !== local?.stripe_checkout_session_id)) await stripe.checkout.sessions.expire(session.id, {}, key(`expire:${session.id}`));
  }
  const { error } = await db.from("program_cycle_adjustments").update({ provider_ref: providerRef, status: record.target === "invoice" ? "applied" : "scheduled", applied_at: record.target === "invoice" ? new Date().toISOString() : null, lease_until: null }).eq("id", record.id);
  if (error) throw error;
}

/** Exact provider evidence is required before a scheduled waiver becomes applied. */
export async function reconcileCycleInvoice(db: DB, stripe: Stripe, invoice: Stripe.Invoice, accountId?: string) {
  const subscriptionId = idOf(invoice.parent?.subscription_details?.subscription);
  if (!subscriptionId || invoice.status !== "paid") return null;
  const programId = invoice.parent?.subscription_details?.metadata?.program_id;
  if (!programId) return null;
  const records = await readCycleAdjustments(db, programId);
  const matching = records.filter(r => r.stripe_subscription_id === subscriptionId && (!shouldUseStripeConnect() || r.stripe_account_id === accountId));
  const exact = matching.find(r => r.stripe_invoice_id === invoice.id);
  if (exact && (exact.status === "applied" || (exact.kind === "external" && await externalReceipt(stripe, invoice, exact.amount_cents, adjustmentOptions(exact.stripe_account_id))))) return exact;
  const scheduled = matching.find(r => r.target === "next" && r.status === "scheduled");
  if (!scheduled) return null;
  const expanded = await stripe.invoices.retrieve(invoice.id, { expand: ["discounts.source.coupon"] }, adjustmentOptions(scheduled.stripe_account_id));
  const used = expanded.discounts.some(d => typeof d !== "string" && idOf(d.source.coupon) === scheduled.provider_ref);
  if (!used) return null;
  const coverage = invoiceBillingCoverage(expanded);
  const correct = expanded.total === 0 && expanded.amount_paid === 0 && coverage.complete && coverage.periods.length === 1 && coverage.periods[0].start * 1000 === Date.parse(scheduled.period_start) && coverage.periods[0].end * 1000 === Date.parse(scheduled.period_end);
  const result = await db.from("program_cycle_adjustments").update({ status: correct ? "applied" : "review", stripe_invoice_id: expanded.id, applied_at: correct ? new Date().toISOString() : null }).eq("id", scheduled.id).eq("status", "scheduled");
  if (result.error) throw result.error;
  return correct ? { ...scheduled, status: "applied" as const, stripe_invoice_id: expanded.id } : null;
}
