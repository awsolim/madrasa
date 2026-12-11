import { requireProgramApplicationDecisionAccess } from "@/lib/programs/auth";
import { recordFinanceAuditEvent } from "@/lib/finance/audit";
import { createApprovedPaymentTerms } from "@/lib/finance/payment-terms";
import { sendPushNotification } from "@/lib/push/send-push";
import { sendProfileNotificationEmails } from "@/lib/email/notifications";
import { getTenantAppUrl } from "@/lib/email/resend";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { logServerError } from "@/lib/monitoring/log-error";

import { expireApprovalCheckout, assertOpeningTuitionIntake } from "@/lib/finance/opening-tuition-server";
import { parseOpeningTuition, openingTuitionPlan } from "@/lib/finance/opening-tuition";
import { billingMonth } from "@/lib/finance/billing-month";

export const runtime = "nodejs";

type ApproveRequestBody = {
  paymentType?: "monthly" | "annual";
  priceMonthlyCents?: number | null;
  priceAnnualCents?: number | null;
  paymentBypassed?: boolean;
  paymentBypassedExternal?: boolean;
  note?: string | null;
  openingTuition?: unknown;
};

export async function POST(request: Request, { params }: { params: Promise<{ programId: string; requestId: string }> }) {
  try {
    const { programId, requestId } = await params;
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
    if (!token) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const supabase = createSupabaseServiceClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser(token);
    if (userError || !user) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const access = await requireProgramApplicationDecisionAccess(supabase, programId, user.id);
    if (!access.ok) {
      return Response.json({ error: access.error }, { status: access.status });
    }

    const body = (await request.json()) as ApproveRequestBody;

    const { data: enrollmentRequest, error: requestError } = await supabase
      .from("enrollment_requests")
      .select("*")
      .eq("id", requestId)
      .eq("program_id", programId)
      .maybeSingle();
    if (requestError || !enrollmentRequest) {
      return Response.json({ error: requestError?.message ?? "Application not found." }, { status: 404 });
    }
    if (!["pending", "waitlisted"].includes(enrollmentRequest.status)) {
      return Response.json({ error: "This application is no longer awaiting a decision." }, { status: 409 });
    }

    const { data: program, error: programError } = await supabase.from("programs").select("*").eq("id", programId).maybeSingle();
    if (programError || !program) {
      return Response.json({ error: programError?.message ?? "Class not found." }, { status: 404 });
    }

    const paymentBypassed = Boolean(body.paymentBypassed);
    const paymentBypassedExternal = paymentBypassed && Boolean(body.paymentBypassedExternal);
    const approvalPaymentType = body.paymentType ?? (enrollmentRequest.payment_type === "annual" ? "annual" : "monthly");
    const approvalPrice = approvalPaymentType === "annual" ? body.priceAnnualCents : body.priceMonthlyCents;
    if (program.is_paid && !paymentBypassed && (!Number.isSafeInteger(approvalPrice) || (approvalPrice ?? 0) < 50 || approvalPrice! > 1_000_000)) {
      return Response.json(
        { error: `Paid approvals need a ${approvalPaymentType === "annual" ? (program.is_ongoing ? "annual subscription" : "Pay in Full") : "monthly"} price of at least $0.50, or choose waived.` },
        { status: 400 },
      );
    }

    const note = body.note?.trim() || null;
    let openingTuition: ReturnType<typeof parseOpeningTuition>;
    try {
      openingTuition = parseOpeningTuition(body.openingTuition);
      if (!openingTuition && program.is_paid && !paymentBypassed && approvalPaymentType === "monthly" && program.monthly_billing_anchor === "first_of_month") {
        openingTuition = { month: billingMonth(enrollmentRequest.requested_at || new Date(), program.schedule_timezone || "UTC"), amountCents: approvalPrice!, settlement: "due" };
      }
      if (openingTuition) {
        if (!program.is_paid || paymentBypassed || approvalPaymentType !== "monthly" || program.monthly_billing_anchor !== "first_of_month") throw new Error("Opening tuition requires a calendar-month subscription.");
        openingTuitionPlan(openingTuition, approvalPrice!, program.schedule_timezone || "UTC", new Date(), !program.is_ongoing && program.billing_end_behavior === "fixed_months" ? program.billing_duration_months ?? program.duration_months : null, false);
      }
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "Enter valid opening tuition." }, { status: 400 });
    }
    if (openingTuition) await assertOpeningTuitionIntake(supabase, programId, enrollmentRequest.student_profile_id);
    const expectedOpeningQuoteId = await expireApprovalCheckout(supabase, requestId);
    await createApprovedPaymentTerms(supabase, {
      enrollmentRequest,
      program,
      actorProfileId: user.id,
      paymentType: approvalPaymentType,
      priceMonthlyCents: paymentBypassed ? 0 : approvalPaymentType === "monthly" ? body.priceMonthlyCents ?? program.price_monthly_cents ?? null : null,
      priceAnnualCents: paymentBypassed ? 0 : approvalPaymentType === "annual" ? body.priceAnnualCents ?? program.price_annual_cents ?? null : null,
      paymentBypassed,
      paymentBypassedExternal,
      openingTuition,
      decisionMode: "approval",
      expectedOpeningQuoteId,
      note,
    });

    const { data: student } = await supabase.from("profiles").select("full_name, email").eq("id", enrollmentRequest.student_profile_id).maybeSingle();
    const label = student?.full_name || student?.email || "this student";
    const summary = paymentBypassed
      ? paymentBypassedExternal
        ? `Application approved for ${label} — payment marked as paid externally.`
        : `Application approved for ${label} — payment waived.`
      : program.is_paid
        ? `Application approved for ${label} at $${((approvalPrice ?? 0) / 100).toFixed(2)} ${approvalPaymentType === "annual" ? (program.is_ongoing ? "/year (annual subscription)" : "(Pay in Full)") : "/month"}.`
        : `Application approved for ${label}.`;
    await recordFinanceAuditEvent(supabase, {
      programId,
      studentProfileId: enrollmentRequest.student_profile_id,
      actorProfileId: user.id,
      eventType: "application_approved",
      summary,
      metadata: { enrollmentRequestId: requestId, paymentType: approvalPaymentType, paymentBypassed, paymentBypassedExternal, openingTuition },
    });

    const { data: mosque } = await supabase.from("mosques").select("slug").eq("id", program.mosque_id).maybeSingle();
    if (mosque) {
      const portalPath = `/registration/${requestId}`;
      const approvalMessage = `${label} · ${program.title}\nComplete registration to join${program.is_paid && !paymentBypassed ? ", including subscription or payment setup" : ""}. Sign in with the account used to apply.`;
      await sendPushNotification(supabase, {
        recipientProfileIds: [enrollmentRequest.parent_profile_id, enrollmentRequest.student_profile_id],
        title: `Application approved · ${program.title}`,
        body: approvalMessage,
        url: portalPath,
        category: "applications",
      });
      await sendProfileNotificationEmails(supabase, [enrollmentRequest.parent_profile_id, enrollmentRequest.student_profile_id], {
        eventKey: `application-approved:${requestId}`,
        category: "applications",
        subject: `Application approved · ${program.title}`,
        title: "Application approved",
        message: approvalMessage,
        preview: `${label}. Complete registration to join.`,
        action: { label: "Complete Registration", href: getTenantAppUrl(mosque.slug, portalPath) },
      }).catch(async (emailError) => {
        await logServerError(supabase, {
          source: "programs.applications.approve.email",
          message: emailError instanceof Error ? emailError.message : "Could not send application approval email.",
          context: { programId, requestId },
        });
      });
    }

    return Response.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not approve application.";
    await logServerError(createSupabaseServiceClient(), {
      source: "programs.applications.approve",
      message,
      context: { ...(await params) },
    });
    return Response.json({ error: message }, { status: 500 });
  }
}
