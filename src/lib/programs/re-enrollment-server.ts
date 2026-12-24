import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { getStripe, shouldUseStripeConnect } from "@/lib/stripe/server";
import { billingMonth, billingMonthBounds } from "@/lib/finance/billing-month";
import { loadPaymentStanding } from "@/lib/finance/payment-standing";
import { invoiceBillingCoverage } from "@/lib/finance/invoice-coverage";
import { paymentHistoryBill, paymentHistoryDetails } from "@/lib/finance/payment-history-server";
import { admissionTracks } from "./section-transition";
type DB = SupabaseClient<Database>;
export type ReturnTerms = Database["public"]["Tables"]["program_payment_terms"]["Row"] & { returning_enrollment_id?: string | null; return_context?: unknown };
class PendingReturnTuitionError extends Error {
  readonly name = "PendingReturnTuitionError";
  constructor(message:string,readonly month:string){super(message);}
}
const idOf = (v: string | { id: string } | null) => typeof v === "string" ? v : v?.id;
const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a],[b]) => a.localeCompare(b)).map(([k,value]) => [k,canonical(value)])) : v;
export async function assertReturnBilling(db: DB, programId: string, studentId: string, enrollmentId: string, currentTermsId?: string) {
  const [enrollment, local, history, operations] = await Promise.all([
    db.from("enrollments").select("id,status").eq("id", enrollmentId).eq("program_id", programId).eq("student_profile_id", studentId).maybeSingle(),
    db.from("program_subscriptions").select("*").eq("program_id", programId).eq("student_profile_id", studentId).maybeSingle(),
    db.from("program_payment_terms").select("*").eq("program_id", programId).eq("student_profile_id", studentId).limit(51),
    db.from("program_cycle_adjustments").select("id,kind,month").eq("program_id", programId).eq("student_profile_id", studentId).in("status", ["processing", "review", "scheduled"]).limit(1),
  ]);
  if ([enrollment,local,history,operations].some(r => r.error) || !enrollment.data || !history.data || history.data.length > 50) throw new Error("Previous enrollment and billing could not be verified.");
  if (!["withdrawn", "kicked", "inactive", "cancelled", "canceled"].includes(enrollment.data.status)) throw new Error("This student is already active or is no longer eligible for a return invitation.");
  if (operations.data?.length) {
    const pending=operations.data[0];
    if(pending.kind==="tuition") {
      const month=/^\d{4}-(0[1-9]|1[0-2])$/.test(pending.month)?new Date(`${pending.month}-15T12:00:00Z`).toLocaleDateString("en-CA",{timeZone:"UTC",month:"long",year:"numeric"}):"an earlier month";
      throw new PendingReturnTuitionError(`Finish or cancel the ${month} tuition change before sending this invitation.`,pending.month);
    }
    throw new Error("A payment adjustment is still pending. Review it in Manage payments before inviting this student back.");
  }
  const priorTerms = history.data.filter(t => t.id !== currentTermsId);
  if (priorTerms.some(t => t.stripe_payment_intent_id && !t.stripe_subscription_id)) throw new Error("Previous one-time payments need individual coverage review before re-enrollment.");
  const priorLocal = local.data?.payment_terms_id !== currentTermsId ? local.data : null;
  if (priorLocal?.stripe_subscription_id && !priorTerms.some(t => t.stripe_subscription_id === priorLocal.stripe_subscription_id)) throw new Error("The previous subscription needs its history linked before re-enrollment.");
  const ids = [...new Set(priorTerms.map(t => t.stripe_subscription_id).filter((v): v is string => Boolean(v)))].sort();
  const sessions = [...new Set(priorTerms.filter(t => !["ended", "cancelled", "superseded", "active", "paid", "waived"].includes(t.status)).map(t => t.stripe_checkout_session_id).filter((v): v is string => Boolean(v)))];
  if (ids.length > 10 || sessions.length > 10) throw new Error("Previous billing needs individual review.");
  const account = local.data?.stripe_account_id;
  if (shouldUseStripeConnect() && (ids.length || sessions.length) && !account) throw new Error("The billing account could not be verified.");
  const options = { ...(shouldUseStripeConnect() && account ? { stripeAccount: account } : {}), timeout: 6000, maxNetworkRetries: 0 };
  if (ids.length || sessions.length) {
    const stripe = getStripe();
    for (const id of ids) {
      const sub = await stripe.subscriptions.retrieve(id, {}, options);
      if (!(sub.metadata.program_id === programId && sub.metadata.student_profile_id === studentId)
        && !(id === priorLocal?.stripe_subscription_id && idOf(sub.customer) === priorLocal.stripe_customer_id)) throw new Error("Previous subscription ownership needs review.");
      if (!["canceled", "incomplete_expired"].includes(sub.status)) throw new Error("The previous subscription has not ended. Resolve it before inviting this student back.");
      if (sub.currency && sub.currency !== "cad") throw new Error("Previous billing uses another currency and needs individual review.");
    }
    for (const id of sessions) {
      const session = await stripe.checkout.sessions.retrieve(id, {}, options);
      if (session.status !== "expired") throw new Error("An earlier checkout still needs confirmation or cancellation. Review it before inviting this student back.");
    }
  }
  if (currentTermsId) {
    const current = history.data.find(t => t.id === currentTermsId) as ReturnTerms | undefined;
    const context = current?.return_context as { month?: string; timeZone?: string; coverage?: unknown } | undefined;
    if (!current || current.returning_enrollment_id !== enrollmentId || !context?.month || !context.timeZone) throw new Error("Return agreement could not be verified.");
    const fresh = await readReturnCoverage(db, programId, studentId, context.month, context.timeZone, ids.length > 0);
    if (JSON.stringify(canonical(fresh.coverage)) !== JSON.stringify(canonical(context.coverage))) throw new Error("Earlier payments changed. The director must cancel this invitation and send a newly reviewed one before payment.");
  }
  return { priorSubscriptionIds: ids, priorTermsIds: priorTerms.map(t => t.id).sort(), localSubscriptionId: priorLocal?.stripe_subscription_id ?? null };
}

async function readReturnCoverage(db: DB, programId: string, studentId: string, month: string, timeZone: string, hasSubscriptions: boolean) {
  const bounds = billingMonthBounds(month, timeZone);
  const loaded = hasSubscriptions ? await loadPaymentStanding(db, programId, studentId, undefined, false) : null;
  if (loaded?.check?.group === "review" || /could not be fully checked|remaining history/i.test(loaded?.check?.explanation || "")) throw new Error("Previous billing history is incomplete. Review it before re-enrollment.");
  const coverage: Array<{ id: string; status: string | null; paidCents: number; refundedCents: number; start: string; end: string }> = [];
  for (const invoice of loaded?.invoices.values() ?? []) {
    if (invoice.status === "void") continue;
    const dates = invoiceBillingCoverage(invoice, timeZone);
    if (!dates.complete || !dates.periods.length) throw new Error("A previous bill has unclear coverage. Review payment history before re-enrollment.");
    if (!dates.periods.some(d => d.start < bounds.end && d.end > bounds.start)) continue;
    if (coverage.length >= 5) throw new Error("This month's previous bills need individual review.");
    const detail = await paymentHistoryDetails(loaded!.stripe!, invoice, paymentHistoryBill(invoice, []), loaded!.options);
    if (detail.processing || !detail.attemptsComplete) throw new Error("A previous payment is still being checked. Wait for confirmation before re-enrollment.");
    coverage.push({ id: invoice.id, status: invoice.status, paidCents: invoice.amount_paid, refundedCents: detail.bill.refundedCents,
      start: new Date(Math.min(...dates.periods.map(d => d.start)) * 1000).toISOString(), end: new Date(Math.max(...dates.periods.map(d => d.end)) * 1000).toISOString() });
  }
  coverage.sort((a,b) => a.id.localeCompare(b.id));
  return { coverage, balanceCents: loaded?.check?.bills.reduce((sum,b) => sum + b.amountCents, 0) ?? 0 };
}

export async function returnInvitationPreview(db: DB, programId: string, studentId: string) {
  const [program, enrollment, request, student, tracks] = await Promise.all([
    db.from("programs").select("*").eq("id", programId).single(),
    db.from("enrollments").select("*").eq("program_id", programId).eq("student_profile_id", studentId).single(),
    db.from("enrollment_requests").select("*").eq("program_id", programId).eq("student_profile_id", studentId).maybeSingle(),
    db.from("profiles").select("id,full_name,account_type").eq("id", studentId).single(),
    db.from("program_tracks").select("id,name,capacity,is_active").eq("program_id", programId).order("name"),
  ]);
  if ([program,enrollment,request,student,tracks].some(r => r.error) || !program.data || !enrollment.data || !student.data || !tracks.data) throw new Error("Return details could not be loaded.");
  const p = program.data;
  if (p.publication_status !== "published" || p.lifecycle_operation_id || p.access_ends_at || !["active", "upcoming"].includes(p.lifecycle_status)) throw new Error("This class is not accepting enrollment changes.");
  if (request.data && !request.data.admission_completed_at && request.data.status === "approved") throw new Error("This student already has an invitation awaiting completion. Open Applications to continue it.");
  const context = await assertReturnBilling(db, programId, studentId, enrollment.data.id);
  let parentId: string | null = null;
  if (student.data.account_type === "child" || request.data?.parent_profile_id) {
    const links = await db.from("parent_child_links").select("parent_profile_id").eq("mosque_id", p.mosque_id).eq("child_profile_id", studentId);
    if (links.error) throw new Error("Parent details could not be verified.");
    const ids = [...new Set(links.data.map(l => l.parent_profile_id))];
    parentId = request.data?.parent_profile_id && ids.includes(request.data.parent_profile_id) ? request.data.parent_profile_id : ids.length === 1 ? ids[0] : null;
    if (!parentId) throw new Error("Link and verify the child's parent before sending a return invitation.");
  }
  const timeZone = p.schedule_timezone || "UTC", month = billingMonth(new Date(), timeZone);
  const { coverage, balanceCents } = await readReturnCoverage(db, programId, studentId, month, timeZone, context.priorSubscriptionIds.length > 0);
  const monthlyCents = request.data?.approved_price_monthly_cents || p.price_monthly_cents || 0;
  const view = { enrollmentId: enrollment.data.id, requestId: request.data?.id ?? null, expectedTermsId: request.data?.payment_terms_id ?? null,
    studentName: student.data.full_name || "Student", parentId, month, timeZone, monthlyCents, isPaid: p.is_paid,
    supportedMonthly: p.monthly_billing_anchor === "first_of_month" && p.offers_monthly_payment !== false, tracks: admissionTracks(p, tracks.data), coverage, balanceCents, context };
  const fingerprint = createHash("sha256").update(JSON.stringify([view, enrollment.data.status, request.data?.status, p.updated_at])).digest("hex");
  return { ...view, fingerprint, program: p, enrollmentRequest: request.data };
}
