import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";
import type { Database, Json } from "@/lib/supabase/types";
import { getStripe } from "@/lib/stripe/server";
import { billingMonth, billingMonthBounds, validBillingMonth } from "./billing-month";
import { openingTuitionPlan, parseOpeningTuition } from "./opening-tuition";
import { expireApprovalCheckout } from "./opening-tuition-server";
import { adjustmentOptions, assertNoPaymentInFlight, readCycleAdjustments } from "./cycle-adjustment-server";
import { invoiceBillingCoverage } from "./invoice-coverage";
import { resolveRefundableCharge } from "./refundable-charge";
import type { CycleAdjustmentRecord } from "./cycle-adjustment";
import type { MonthTuitionSnapshot, MonthTuitionChange, MonthTuitionInvoice } from "./month-tuition";

type DB = SupabaseClient<Database>;
const idOf = (value: string | { id: string } | null | undefined) => typeof value === "string" ? value : value?.id ?? null;
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => [k, canonical(v)])) : value;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");

async function subscriptionInvoices(stripe: Stripe, subscriptionId: string, options: Stripe.RequestOptions) {
  const invoices: Stripe.Invoice[] = [];
  for (let page = 0; page < 3; page++) {
    const result = await stripe.invoices.list({ subscription: subscriptionId, limit: 100, ...(invoices.length ? { starting_after: invoices.at(-1)!.id } : {}) }, options);
    invoices.push(...result.data);
    if (!result.has_more) return invoices;
    if (!result.data.length) break;
  }
  throw new Error("This billing history needs individual review.");
}

async function checkPaidReceipt(stripe: Stripe, invoice: Stripe.Invoice, options: Stripe.RequestOptions) {
  if (!invoice.amount_paid) return;
  const payments = await stripe.invoicePayments.list({ invoice: invoice.id, status: "paid", limit: 100 }, options);
  if (payments.has_more || !payments.data.length) throw new Error("Paid receipts could not be fully verified.");
  if (payments.data.every(p => p.payment.type === "payment_record")) {
    if (payments.data.reduce((sum, p) => sum + (p.amount_paid ?? 0), 0) !== invoice.amount_paid) throw new Error("External receipts need review.");
    return;
  }
  const paid = await resolveRefundableCharge(stripe, { amount_cents: invoice.amount_paid, stripe_invoice_id: invoice.id, stripe_charge_id: null, stripe_payment_intent_id: null }, options);
  if (paid.charge.amount_refunded || paid.charge.disputed) throw new Error("A refunded or disputed payment needs individual review before changing this month's tuition.");
}

/** All money is read from Stripe; local status alone never proves payment. */
export async function previewMonthTuition(db: DB, programId: string, studentId: string, month?: string, ignoreOperationId?: string): Promise<MonthTuitionSnapshot> {
  const [programResult, localResult, profileResult, records] = await Promise.all([
    db.from("programs").select("*").eq("id", programId).single(),
    db.from("program_subscriptions").select("*").eq("program_id", programId).eq("student_profile_id", studentId).maybeSingle(),
    db.from("profiles").select("full_name").eq("id", studentId).single(),
    readCycleAdjustments(db, programId, studentId),
  ]);
  if (programResult.error || localResult.error || profileResult.error) throw new Error("Billing records could not be loaded.");
  const program = programResult.data, local = localResult.data;
  if (program.monthly_billing_anchor !== "first_of_month") throw new Error("Adjust month is available for calendar-month tuition. Use the existing payment adjustment for other plans.");
  if (program.lifecycle_operation_id || program.access_ends_at || ["cancelled", "archived", "completed"].includes(program.lifecycle_status)) throw new Error("This class needs individual billing review.");
  const timeZone = program.schedule_timezone || "UTC", currentMonth = billingMonth(new Date(), timeZone), selected = month ?? currentMonth;
  if (!validBillingMonth(selected) || selected > currentMonth) throw new Error("Choose the current month or an earlier month.");
  const previous = records.filter(r => r.kind === "tuition" && r.month === selected && r.id !== ignoreOperationId).sort((a,b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))[0];
  const pending = records.find(r => r.id !== ignoreOperationId && ["processing", "review"].includes(r.status));
  if (pending) throw new Error(`A payment change is still being checked (${pending.month}). Recheck it before starting another.`);
  const requestResult = await db.from("enrollment_requests").select("*").eq("program_id", programId).eq("student_profile_id", studentId).eq("status", "approved").maybeSingle();
  if (requestResult.error) throw new Error("Registration could not be verified.");
  const request = requestResult.data;
  const termsResult = request?.payment_terms_id ? await db.from("program_payment_terms").select("*").eq("id", request.payment_terms_id).maybeSingle() : { data: null, error: null };
  if (termsResult.error) throw new Error("Tuition terms could not be loaded.");
  const terms = termsResult.data;
  const bounds = billingMonthBounds(selected, timeZone);
  let snapshot: Omit<MonthTuitionSnapshot, "fingerprint">;
  if (request && !request.admission_completed_at) {
    if (!terms || terms.payment_type !== "monthly") throw new Error("This registration does not have monthly payment terms.");
    if (local?.stripe_subscription_id) {
      const returning = (terms as import("@/lib/programs/re-enrollment-server").ReturnTerms | null)?.returning_enrollment_id;
      if (!returning) throw new Error("An existing subscription needs review before changing this registration.");
      const { assertReturnBilling } = await import("@/lib/programs/re-enrollment-server");
      await assertReturnBilling(db, programId, studentId, returning, terms!.id);
    }
    const opening = parseOpeningTuition(terms.opening_tuition);
    // Old approvals promised checkout-based pricing. Converting one to an exact
    // agreement must not invent fees for earlier, unapproved months.
    const firstMonth = opening?.month ?? currentMonth;
    if (selected < firstMonth) throw new Error("Choose a month on or after this registration's first month.");
    const policy = opening ?? { month: firstMonth, amountCents: terms.amount_cents!, settlement: "due" as const };
    const plan = openingTuitionPlan(policy, terms.amount_cents!, terms.monthly_billing_timezone || timeZone, new Date(), terms.billing_months, false);
    const target = plan.months.find(m => m.month === selected);
    if (!target) throw new Error("This month is outside the approved billing period.");
    const mosque = await db.from("mosques").select("stripe_account_id").eq("id", program.mosque_id).single();
    if (mosque.error) throw new Error("Billing account could not be loaded.");
    snapshot = { source: "registration", month: selected, firstMonth, currentMonth, timeZone,
      tuitionCents: target.settlement === "waiver" ? 0 : target.amountCents, paidCents: target.settlement === "external" ? target.amountCents : 0,
      monthlyCents: terms.amount_cents!, programTitle: program.title, studentName: profileResult.data.full_name || "Student",
      requestId: request.id, termsId: terms.id, subscriptionId: null, customerId: null, accountId: mosque.data.stripe_account_id,
      previousId: previous?.id ?? null, invoices: [], opening, needsExactAgreement: !opening };
  } else {
    if (!local?.stripe_subscription_id || !local.stripe_customer_id || local.payment_type !== "monthly") throw new Error("No completed monthly subscription was found for this student.");
    const stripe = getStripe(), options = adjustmentOptions(local.stripe_account_id);
    const sub = await stripe.subscriptions.retrieve(local.stripe_subscription_id, {}, options);
    if (idOf(sub.customer) !== local.stripe_customer_id || sub.items.has_more || sub.items.data.length !== 1 || sub.items.data[0].price.recurring?.interval !== "month" || sub.items.data[0].price.currency !== "cad") throw new Error("Subscription ownership or monthly pricing needs review.");
    const historyTerms = await db.from("program_payment_terms").select("stripe_subscription_id").eq("program_id", programId).eq("student_profile_id", studentId).not("stripe_subscription_id", "is", null).limit(51);
    if (historyTerms.error || historyTerms.data.length > 50) throw new Error("Earlier billing could not be fully checked.");
    const earlierIds = [...new Set(historyTerms.data.map(t=>t.stripe_subscription_id).filter((id): id is string => Boolean(id && id !== sub.id)))];
    if (earlierIds.length > 5) throw new Error("Earlier subscriptions need individual review.");
    for (const id of earlierIds) {
      const earlier = await stripe.subscriptions.retrieve(id, {}, options);
      if (earlier.start_date < bounds.end && (!earlier.ended_at || earlier.ended_at > bounds.start)) {
        // A replaced, cancelled attempt can share the calendar month without
        // representing tuition received or still owed. Prove that from Stripe;
        // dates or a locally superseded status alone are not enough.
        const replaced = earlier.status === "canceled" && earlier.ended_at && earlier.ended_at <= sub.start_date
          && earlier.metadata.program_id === programId && earlier.metadata.student_profile_id === studentId;
        const earlierInvoices = replaced ? await subscriptionInvoices(stripe, earlier.id, options) : null;
        const noMoneyOrDebt = earlierInvoices && earlierInvoices.every(invoice => invoice.amount_paid === 0
          && !invoice.pre_payment_credit_notes_amount && !invoice.post_payment_credit_notes_amount
          && (invoice.status === "void" || (invoice.status === "paid" && invoice.total === 0 && invoice.amount_remaining === 0)));
        if (!noMoneyOrDebt) throw new Error("More than one subscription has payments or unresolved billing for this month. Review their payments before adjusting tuition.");
      }
    }
    const opening = parseOpeningTuition(terms?.opening_tuition ?? (sub.metadata.opening_tuition ? JSON.parse(sub.metadata.opening_tuition) : null));
    const firstMonth = opening?.month ?? billingMonth(sub.start_date * 1000, timeZone);
    if (selected < firstMonth || (sub.ended_at && bounds.start >= sub.ended_at)) throw new Error("This month is outside the student's billing period.");
    const all = await subscriptionInvoices(stripe, sub.id, options);
    const invoices: MonthTuitionInvoice[] = [];
    for (const invoice of all) {
      if (ignoreOperationId && invoice.metadata?.month_tuition_change_id === ignoreOperationId) continue;
      if (invoice.status === "void") continue;
      const coverage = invoiceBillingCoverage(invoice, timeZone);
      if (!coverage.complete) throw new Error("Invoice dates or line items could not be fully verified. Individual review is required.");
      const overlap = coverage.periods.some(p => billingMonth(p.start * 1000, timeZone) === selected || (p.start < bounds.end && p.end > bounds.start && billingMonth(p.start * 1000, timeZone) !== billingMonth((p.end - 12 * 3600) * 1000, timeZone)));
      if (!overlap) continue;
      if (!coverage.complete || invoice.lines.has_more || invoice.currency !== "cad" || invoice.status === "draft" || invoice.post_payment_credit_notes_amount > 0) throw new Error("A complex, preparing or refunded bill needs individual review.");
      const allocation = coverage.openingAllocations?.find(a => a.month === selected);
      if (coverage.openingAllocations && !allocation) continue;
      if (allocation && (coverage.openingAllocations!.length > 1 || allocation.settlement !== "due")) {
        if (invoice.status !== "paid" || invoice.pre_payment_credit_notes_amount || invoice.amount_remaining) throw new Error("A shared catch-up invoice needs individual review before changing a single month.");
        await checkPaidReceipt(stripe, invoice, options);
        const paid = allocation.settlement === "waiver" ? 0 : allocation.amountCents;
        invoices.push({ id: invoice.id, status: "paid", totalCents: paid, paidCents: paid, remainingCents: 0, creditedCents: 0, canCredit: false });
      } else {
        if (coverage.periods.length !== 1 || coverage.periods[0].end - coverage.periods[0].start > 32 * 86400) throw new Error("This bill covers more than one month and needs review.");
        await checkPaidReceipt(stripe, invoice, options);
        invoices.push({ id: invoice.id, status: invoice.status, totalCents: invoice.total, paidCents: invoice.amount_paid,
          remainingCents: invoice.amount_remaining, creditedCents: invoice.pre_payment_credit_notes_amount ?? 0, canCredit: true });
      }
    }
    if (invoices.length > 10) throw new Error("Too many bills cover this month. Individual review is required.");
    const knownWaiver = sub.metadata.opening_period_waived === "true" && selected === firstMonth;
    if (!invoices.length && !knownWaiver && !(opening && selected === opening.month && opening.settlement !== "due")) throw new Error("No verified tuition bill exists for this month. Review payment history before setting an amount.");
    const externalOpening = !invoices.length && opening?.settlement === "external" && selected === firstMonth ? opening.amountCents : 0;
    const tuitionCents = invoices.reduce((sum,i) => sum + i.totalCents - i.creditedCents, externalOpening);
    const paidCents = invoices.reduce((sum,i) => sum + i.paidCents, externalOpening);
    if (tuitionCents < paidCents || invoices.some(i => i.totalCents - i.creditedCents !== i.paidCents + i.remainingCents)) throw new Error("Credits or partial receipts need individual review.");
    snapshot = { source: "subscription", month: selected, firstMonth, currentMonth, timeZone, tuitionCents, paidCents,
      monthlyCents: local.amount_cents!, programTitle: program.title, studentName: profileResult.data.full_name || "Student",
      requestId: request?.id ?? local.enrollment_request_id, termsId: terms?.id ?? local.payment_terms_id, subscriptionId: sub.id,
      customerId: local.stripe_customer_id, accountId: local.stripe_account_id, previousId: previous?.id ?? null,
      invoices: invoices.sort((a,b) => a.id.localeCompare(b.id)), opening, needsExactAgreement: false };
  }
  return { ...snapshot, fingerprint: digest(snapshot) };
}

export async function applyMonthTuitionChange(db: DB, record: CycleAdjustmentRecord) {
  if (record.kind !== "tuition" || record.target !== "month" || !record.tuition_change) throw new Error("This is not a monthly tuition change.");
  if (record.status === "applied") return;
  if (record.status === "cancelled") throw new Error("This change was cancelled. Reopen the month before making another change.");
  const claimed = await db.rpc("claim_month_tuition_change", { p_id: record.id });
  if (claimed.error || !claimed.data) throw new Error("This change is still processing. Recheck it shortly.");
  try {
  const change = record.tuition_change as unknown as MonthTuitionChange;
  const stripe = getStripe(), options = adjustmentOptions(record.stripe_account_id);
  const key = (step: string) => ({ ...options, idempotencyKey: `tuition:${record.id}:${step}` });
  let providerRef: string | null = record.provider_ref;
  if (change.source === "registration") {
    const policy = change.opening ?? { month: change.firstMonth, amountCents: change.monthlyCents, settlement: "due" as const };
    const opening = parseOpeningTuition(change.month === policy.month ? { ...policy, amountCents: change.desiredCents, settlement: change.desiredCents === 0 ? "waiver" : "due" }
      : { ...policy, monthAmounts: { ...policy.monthAmounts, [change.month]: change.desiredCents } })!;
    const terms = await db.from("program_payment_terms").select("opening_tuition").eq("id", change.termsId!).single();
    if (terms.error) throw new Error("Payment terms could not be checked.");
    if (digest(terms.data.opening_tuition) !== digest(opening)) {
      const current = await previewMonthTuition(db, record.program_id, record.student_profile_id, change.month, record.id);
      if (current.fingerprint !== change.fingerprint) throw new Error("The registration changed. No tuition was changed; individual review is required.");
      const quoteId = await expireApprovalCheckout(db, change.requestId!);
      const saved = await db.rpc("set_registration_month_tuition", { p_request_id: change.requestId!, p_actor_id: record.actor_profile_id, p_terms_id: change.termsId!, p_quote_id: quoteId, p_opening: opening as unknown as Json });
      if (saved.error) throw new Error(saved.error.message);
    }
    providerRef = `registration:${change.termsId}`;
  } else if (change.desiredCents > change.tuitionCents) {
    const amount = change.desiredCents - change.tuitionCents;
    const history = await subscriptionInvoices(stripe, change.subscriptionId!, options);
    let invoice = history.find(i => i.metadata?.month_tuition_change_id === record.id);
    if (!invoice) {
      const current = await previewMonthTuition(db, record.program_id, record.student_profile_id, change.month, record.id);
      if (current.fingerprint !== change.fingerprint) throw new Error("Payments changed. Recheck this change before another payment request is created.");
      const customer = await stripe.customers.retrieve(change.customerId!, {}, options);
      if (customer.deleted || customer.balance !== 0) throw new Error("A credit balance needs review before creating an additional tuition bill.");
      // Stripe forbids pending_invoice_items_behavior together with subscription.
      // Do not mix pending charges into this exact tuition balance.
      const pending = await stripe.invoiceItems.list({ customer: change.customerId!, pending: true, limit: 1 }, options);
      if (pending.data.length || pending.has_more) throw new Error("Pending invoice items need review before creating an additional tuition bill.");
      invoice = await stripe.invoices.create({ customer: change.customerId!, subscription: change.subscriptionId!, collection_method: "send_invoice", days_until_due: 0,
        auto_advance: false, discounts: [],
        description: `${change.studentName} · ${change.programTitle} · ${new Date(`${change.month}-15T12:00:00Z`).toLocaleDateString("en-CA", { timeZone: "UTC", month: "long", year: "numeric" })} tuition`,
        metadata: { month_tuition_change_id: record.id, program_id: record.program_id, student_profile_id: record.student_profile_id, tuition_month: change.month, tuition_start: String(Date.parse(record.period_start)/1000), tuition_end: String(Date.parse(record.period_end)/1000) },
      }, key("invoice"));
    }
    if (invoice.status === "draft") {
      if (!invoice.lines.data.length) await stripe.invoiceItems.create({ customer: change.customerId!, invoice: invoice.id, amount, currency: "cad", discountable: false,
        description: `${new Date(`${change.month}-15T12:00:00Z`).toLocaleDateString("en-CA", { timeZone: "UTC", month: "long", year: "numeric" })} tuition balance · ${change.studentName}`, period: { start: Date.parse(record.period_start)/1000, end: Date.parse(record.period_end)/1000 }, metadata: { month_tuition_change_id: record.id },
      }, key("item"));
      const draft = await stripe.invoices.retrieve(invoice.id, {}, options);
      if (draft.lines.has_more || draft.lines.data.length !== 1 || draft.total !== amount || draft.lines.data[0].amount !== amount) throw new Error("The payment request total needs review. No link was sent.");
      invoice = await stripe.invoices.finalizeInvoice(invoice.id, { auto_advance: false }, key("finalize"));
    }
    if (idOf(invoice.customer) !== change.customerId || idOf(invoice.parent?.subscription_details?.subscription) !== change.subscriptionId || invoice.total !== amount || !["open", "paid"].includes(invoice.status ?? "") || (invoice.status === "paid" && invoice.amount_paid !== amount)) throw new Error("The payment request could not be verified. Recheck it before trying again.");
    const baseline = await previewMonthTuition(db, record.program_id, record.student_profile_id, change.month, record.id);
    if (baseline.tuitionCents !== change.tuitionCents || baseline.customerId !== change.customerId || baseline.subscriptionId !== change.subscriptionId) throw new Error("Earlier tuition changed while this request was prepared. Recheck or cancel the unfinished change.");
    providerRef = invoice.id;
  } else {
    // Only reduce unpaid tuition. Stripe rejects explicit zero refund amounts;
    // omit post-payment allocations entirely. If payment races this request,
    // their absent allocations cannot satisfy a positive post_payment_amount.
    for (const step of change.credits) {
      const invoice = await stripe.invoices.retrieve(step.invoiceId, {}, options);
      if (idOf(invoice.customer) !== change.customerId || idOf(invoice.parent?.subscription_details?.subscription) !== change.subscriptionId) throw new Error("Invoice ownership changed.");
      const notes = await stripe.creditNotes.list({ invoice: invoice.id, limit: 100 }, options);
      if (notes.has_more) throw new Error("Credit-note history needs review.");
      let note = notes.data.find(n => n.metadata?.month_tuition_change_id === record.id && n.status === "issued");
      if (!note) {
        const original = change.invoices.find(i => i.id === invoice.id)!;
        if (!["open", "uncollectible"].includes(invoice.status ?? "") || invoice.amount_paid !== original.paidCents || invoice.amount_remaining !== original.remainingCents) throw new Error("This invoice changed or was paid. Review it before reducing tuition.");
        await assertNoPaymentInFlight(stripe, invoice.id, options);
        const preview=await stripe.creditNotes.preview({invoice:invoice.id,amount:step.amountCents},options);
        if(preview.pre_payment_amount!==step.amountCents||preview.post_payment_amount!==0) throw new Error("The bill was paid or changed. Review it before reducing tuition.");
        note = await stripe.creditNotes.create({ invoice: invoice.id, amount: step.amountCents,
          reason: "order_change", memo: record.reason, metadata: { month_tuition_change_id: record.id } }, key(`credit:${invoice.id}`));
      }
      if (note.amount !== step.amountCents || note.post_payment_amount !== 0) throw new Error("Credit confirmation needs individual review.");
      providerRef = note.id;
    }
    const verified = await previewMonthTuition(db, record.program_id, record.student_profile_id, change.month, record.id);
    if (verified.tuitionCents !== change.desiredCents) throw new Error("The revised balance is still being checked. Recheck this change before trying again.");
  }
  const saved = await db.from("program_cycle_adjustments").update({ status: "applied", provider_ref: providerRef, applied_at: new Date().toISOString(), lease_until: null }).eq("id", record.id).eq("status", "processing");
  if (saved.error) throw new Error("The change is still being checked. Reopen it to confirm the result.");
  } catch(error) {
    // A failed request has finished holding its lease. Keep the operation and
    // provider evidence intact, but allow an immediate recheck or cancellation.
    await db.from("program_cycle_adjustments").update({lease_until:null}).eq("id",record.id).eq("status","processing");
    throw error;
  }
}

/** Cancel only unfinished work. Issued credits are kept, never silently reversed. */
export async function cancelMonthTuitionChange(db: DB, record: CycleAdjustmentRecord, actorId = record.actor_profile_id) {
  if (record.kind !== "tuition" || !record.tuition_change) throw new Error("Choose a monthly tuition change.");
  if (record.status === "cancelled") return "cancelled";
  if (record.status === "applied") return "applied";
  const claimed = await db.rpc("claim_month_tuition_change", { p_id: record.id });
  if (claimed.error || !claimed.data) throw new Error("This change is still processing. Wait a few minutes before cancelling it.");
  try {
    const change = record.tuition_change as unknown as MonthTuitionChange;
    if (change.source === "registration") {
      const current = await db.from("program_payment_terms").select("opening_tuition").eq("id", change.termsId!).single();
      if (current.error) throw new Error("The current agreement could not be checked.");
      const policy = parseOpeningTuition(current.data.opening_tuition);
      const amount = policy ? change.month === policy.month ? policy.settlement === "waiver" ? 0 : policy.amountCents : policy.monthAmounts?.[change.month] ?? change.monthlyCents : null;
      if (policy && amount === change.desiredCents) {
        const saved = await db.from("program_cycle_adjustments").update({ status: "applied", applied_at: new Date().toISOString(), lease_until: null }).eq("id", record.id);
        if (saved.error) throw saved.error;
        return "applied";
      }
    } else if (change.desiredCents > change.tuitionCents) {
      const stripe = getStripe(), options = adjustmentOptions(change.accountId);
      const history = await subscriptionInvoices(stripe, change.subscriptionId!, options);
      const matches = history.filter(i=>i.metadata?.month_tuition_change_id === record.id);
      if (matches.length > 1) throw new Error("Payment requests need individual review.");
      const invoice = matches[0];
      if (invoice) {
        if (idOf(invoice.customer) !== change.customerId || idOf(invoice.parent?.subscription_details?.subscription) !== change.subscriptionId) throw new Error("Invoice ownership changed.");
        if (invoice.amount_paid > 0) throw new Error("A payment was received. Recheck the change to finish recording it.");
        await assertNoPaymentInFlight(stripe, invoice.id, options);
        if (invoice.status === "draft") await stripe.invoices.del(invoice.id, {}, { ...options, idempotencyKey: `tuition:${record.id}:cancel-draft` });
        else if (["open", "uncollectible"].includes(invoice.status ?? "")) await stripe.invoices.voidInvoice(invoice.id, {}, { ...options, idempotencyKey: `tuition:${record.id}:cancel-invoice` });
        else if (invoice.status !== "void") throw new Error("The invoice changed. Recheck it before cancelling.");
      }
    }
    const saved = await db.from("program_cycle_adjustments").update({ status: "cancelled", lease_until: null, tuition_change: { ...change, cancelledBy: actorId } as unknown as Json }).eq("id", record.id);
    if (saved.error) throw new Error("Cancellation is still being confirmed. Recheck before creating another change.");
    return "cancelled";
  } catch (error) {
    // Release the lease so a provider/read failure can be rechecked immediately.
    // Keep the operation unfinished until cancellation is confirmed.
    await db.from("program_cycle_adjustments").update({ lease_until: null }).eq("id", record.id).eq("status", "processing");
    throw error;
  }
}
