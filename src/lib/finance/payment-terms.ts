import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/supabase/types";
import { parseOpeningTuition, type OpeningTuition } from "./opening-tuition";

type SupaClient = SupabaseClient<Database>;
type EnrollmentRequestRow = Database["public"]["Tables"]["enrollment_requests"]["Row"];
type ProgramRow = Database["public"]["Tables"]["programs"]["Row"];
export type ProgramPaymentTermsRow = Database["public"]["Tables"]["program_payment_terms"]["Row"];

type ApprovedPaymentInput = {
  enrollmentRequest: EnrollmentRequestRow;
  program: ProgramRow;
  actorProfileId: string | null;
  paymentType?: "monthly" | "annual";
  priceMonthlyCents?: number | null;
  priceAnnualCents?: number | null;
  paymentBypassed?: boolean;
  paymentBypassedExternal?: boolean;
  note?: string | null;
  openingTuition?: OpeningTuition | null;
  decisionMode?: "approval" | "pricing" | "compatibility";
  expectedOpeningQuoteId?: string | null;
  returnInvitation?: { enrollmentId: string; operationId: string; trackIds: string[]; context: Record<string, unknown> };
};

function approvedPriceFor(input: ApprovedPaymentInput, paymentType: "monthly" | "annual") {
  if (input.paymentBypassed) {
    return 0;
  }
  if (paymentType === "annual") {
    return input.priceAnnualCents ?? input.enrollmentRequest.approved_price_annual_cents ?? input.program.price_annual_cents ?? null;
  }
  return input.priceMonthlyCents ?? input.enrollmentRequest.approved_price_monthly_cents ?? input.program.price_monthly_cents ?? null;
}

function paymentTypeFor(input: ApprovedPaymentInput): "free" | "waived" | "monthly" | "pay_in_full" | "annual" {
  if (!input.program.is_paid) {
    return "free";
  }
  if (input.paymentBypassed) {
    return "waived";
  }
  if ((input.paymentType ?? input.enrollmentRequest.payment_type) !== "annual") {
    return "monthly";
  }
  // Annual means two different things depending on duration: a fixed-length program has a
  // known end, so "annual" is a one-time lump sum covering it ("pay_in_full"). An ongoing
  // program has no end, so "annual" must be a genuine recurring yearly subscription instead.
  return input.program.is_ongoing ? "annual" : "pay_in_full";
}

function billingEndBehaviorFor(program: ProgramRow, paymentType: string) {
  if (paymentType === "monthly") {
    return !program.is_ongoing && program.billing_end_behavior === "fixed_months" ? "fixed_month_count" : "ongoing_until_cancelled";
  }
  if (paymentType === "annual") {
    return "ongoing_until_cancelled";
  }
  return "not_applicable";
}

function billingMonthsFor(program: ProgramRow, paymentType: string) {
  if (paymentType !== "monthly" || program.is_ongoing || program.billing_end_behavior !== "fixed_months") {
    return null;
  }
  return program.billing_duration_months ?? program.duration_months ?? null;
}

function statusFor(paymentType: string) {
  if (paymentType === "monthly" || paymentType === "pay_in_full" || paymentType === "annual") {
    return "payment_required";
  }
  return "pending_confirmation";
}

export async function createApprovedPaymentTerms(supabase: SupaClient, input: ApprovedPaymentInput) {
  const paymentType = paymentTypeFor(input);
  const isAnnualPricing = paymentType === "pay_in_full" || paymentType === "annual";
  const amountCents = paymentType === "monthly" ? approvedPriceFor(input, "monthly") : isAnnualPricing ? approvedPriceFor(input, "annual") : 0;
  const now = new Date().toISOString();

  const openingTuition = parseOpeningTuition(input.openingTuition);
  let inheritedReturn: { returning_enrollment_id?: string | null; return_context?: Json } | null = null;
  if (!input.returnInvitation && input.enrollmentRequest.payment_terms_id) {
    const previous = await supabase.from("program_payment_terms").select("*").eq("id", input.enrollmentRequest.payment_terms_id).maybeSingle();
    if (previous.error) throw previous.error;
    inheritedReturn = previous.data as { returning_enrollment_id?: string | null; return_context?: Json } | null;
  }
  if (openingTuition && (paymentType !== "monthly" || input.program.monthly_billing_anchor !== "first_of_month")) throw new Error("Opening tuition is available for calendar-month subscriptions only.");
  const payload = {
      mosque_id: input.enrollmentRequest.mosque_id,
      program_id: input.enrollmentRequest.program_id,
      enrollment_request_id: input.enrollmentRequest.id,
      student_profile_id: input.enrollmentRequest.student_profile_id,
      parent_profile_id: input.enrollmentRequest.parent_profile_id,
      payment_type: paymentType,
      amount_cents: amountCents,
      currency: "cad",
      billing_months: billingMonthsFor(input.program, paymentType),
      billing_start_behavior: paymentType === "monthly" ? input.program.billing_start_behavior ?? "on_payment" : "not_applicable",
      monthly_billing_anchor: paymentType === "monthly" ? input.program.monthly_billing_anchor : "signup_date",
      monthly_billing_timezone: input.program.schedule_timezone,
      billing_end_behavior: billingEndBehaviorFor(input.program, paymentType),
      program_start_date_snapshot: input.program.start_date ?? null,
      program_end_date_snapshot: input.program.end_date ?? null,
      status: statusFor(paymentType),
      approved_by: input.actorProfileId,
      approved_at: now,
      internal_note: input.note ?? null,
      opening_tuition: openingTuition,
      ...(inheritedReturn?.returning_enrollment_id ? { returning_enrollment_id: inheritedReturn.returning_enrollment_id, return_context: inheritedReturn.return_context } : {}),
      expected_opening_quote_id: input.expectedOpeningQuoteId ?? null,
      legacy_external: Boolean(input.paymentBypassedExternal),
      updated_at: now,
    };
  const { data, error } = input.returnInvitation ? await supabase.rpc("invite_student_back" as never, {
    p_terms: { ...payload, returning_enrollment_id: input.returnInvitation.enrollmentId, return_context: input.returnInvitation.context },
    p_expected_terms_id: input.enrollmentRequest.payment_terms_id,
    p_enrollment_id: input.returnInvitation.enrollmentId, p_operation_id: input.returnInvitation.operationId, p_track_ids: input.returnInvitation.trackIds,
  } as never) : await supabase.rpc("save_application_payment_terms", {
    p_terms: payload,
    p_mode: input.decisionMode ?? "compatibility",
    p_expected_terms_id: input.enrollmentRequest.payment_terms_id,
  });
  const terms = data as unknown as ProgramPaymentTermsRow | null;

  if (error || !terms) {
    throw new Error(error?.message ?? "Could not create approved payment terms.");
  }

  return terms;
}

export async function getCurrentPaymentTermsForRequest(
  supabase: SupaClient,
  enrollmentRequestId: string,
): Promise<ProgramPaymentTermsRow | null> {
  const { data: enrollmentRequest, error: requestError } = await supabase
    .from("enrollment_requests")
    .select("payment_terms_id")
    .eq("id", enrollmentRequestId)
    .maybeSingle();
  if (requestError) throw requestError;

  if (enrollmentRequest?.payment_terms_id) {
    const { data: terms, error } = await supabase.from("program_payment_terms").select("*").eq("id", enrollmentRequest.payment_terms_id).maybeSingle();
    if (error) throw error;
    if (!terms) throw new Error("Approved payment terms are unavailable. Please try again.");
    if (terms && !["superseded", "cancelled", "ended"].includes(terms.status)) {
      return terms;
    }
  }

  const { data: terms, error } = await supabase
    .from("program_payment_terms")
    .select("*")
    .eq("enrollment_request_id", enrollmentRequestId)
    .not("status", "in", "(superseded,cancelled,ended)")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return terms ?? null;
}

export async function ensurePaymentTermsForRequest(supabase: SupaClient, enrollmentRequestId: string, actorProfileId: string | null) {
  const currentTerms = await getCurrentPaymentTermsForRequest(supabase, enrollmentRequestId);
  if (currentTerms) {
    return currentTerms;
  }

  const { data: enrollmentRequest, error: requestError } = await supabase
    .from("enrollment_requests")
    .select("*")
    .eq("id", enrollmentRequestId)
    .maybeSingle();
  if (requestError || !enrollmentRequest) {
    throw new Error(requestError?.message ?? "Enrollment request not found.");
  }

  const { data: program, error: programError } = await supabase
    .from("programs")
    .select("*")
    .eq("id", enrollmentRequest.program_id)
    .maybeSingle();
  if (programError || !program) {
    throw new Error(programError?.message ?? "Program not found.");
  }

  return createApprovedPaymentTerms(supabase, {
    enrollmentRequest,
    program,
    actorProfileId,
    paymentType: enrollmentRequest.payment_type === "annual" ? "annual" : "monthly",
    priceMonthlyCents: enrollmentRequest.approved_price_monthly_cents,
    priceAnnualCents: enrollmentRequest.approved_price_annual_cents,
    paymentBypassed: enrollmentRequest.payment_bypassed || !program.is_paid,
    paymentBypassedExternal: enrollmentRequest.payment_bypass_external,
    note: "Compatibility terms created from the approved application.",
  });
}

export async function markPaymentTermsCheckoutStarted(
  supabase: SupaClient,
  params: { paymentTermsId: string; stripeCheckoutSessionId: string; stripePriceId: string },
) {
  const { error } = await supabase
    .from("program_payment_terms")
    .update({
      status: "checkout_pending",
      stripe_checkout_session_id: params.stripeCheckoutSessionId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.paymentTermsId);
  if (error) throw error;
}

export async function markPaymentTermsNoPaymentCompleted(
  supabase: SupaClient,
  params: { paymentTermsId: string; paymentType: string; enrollmentId?: string | null },
) {
  const { error } = await supabase
    .from("program_payment_terms")
    .update({
      status: params.paymentType === "waived" ? "waived" : "active",
      enrollment_id: params.enrollmentId ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", params.paymentTermsId);
  if (error) throw error;
}
