import { randomUUID } from "node:crypto";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { requireProgramApplicationDecisionAccess, requireProgramEnrollmentAccess } from "@/lib/programs/auth";
import { requireProgramFinanceAccess } from "@/lib/finance/auth";
import { returnInvitationPreview } from "@/lib/programs/re-enrollment-server";
import { createApprovedPaymentTerms } from "@/lib/finance/payment-terms";
import { parseOpeningTuition, openingTuitionPlan } from "@/lib/finance/opening-tuition";
import { sendProfileNotificationEmails } from "@/lib/email/notifications";
import { getTenantAppUrl } from "@/lib/email/resend";
import { sendPushNotification } from "@/lib/push/send-push";
import { logServerError } from "@/lib/monitoring/log-error";
import type { Database } from "@/lib/supabase/types";
export const runtime = "nodejs";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export async function POST(request: Request, { params }: { params: Promise<{ programId: string; studentId: string }> }) {
  const db = createSupabaseServiceClient(), { programId, studentId } = await params;
  try {
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
    if (!token) return Response.json({ error: "Sign in required." }, { status: 401, headers });
    const { data: { user }, error } = await db.auth.getUser(token);
    if (error || !user) return Response.json({ error: "Sign in required." }, { status: 401, headers });
    for (const check of [requireProgramEnrollmentAccess, requireProgramApplicationDecisionAccess]) {
      const access = await check(db, programId, user.id);
      if (!access.ok) return Response.json({ error: access.error }, { status: access.status, headers });
    }
    const program = await db.from("programs").select("*").eq("id", programId).single();
    if (program.error) throw new Error("Class details could not be loaded.");
    if (program.data.is_paid) {
      const access = await requireProgramFinanceAccess(db, programId, user.id);
      if (!access.ok) return Response.json({ error: access.error }, { status: access.status, headers });
    }
    const body = await request.json();
    if (!["preview", "confirm"].includes(body.action)) return Response.json({ error: "Review the return invitation first." }, { status: 400, headers });
    if (body.action === "confirm" && (body.confirmed !== true || !uuid(body.operationId))) return Response.json({ error: "Confirm the reviewed invitation." }, { status: 400, headers });
    let terms: Database["public"]["Tables"]["program_payment_terms"]["Row"] | undefined;
    if (body.action === "confirm" && uuid(body.operationId)) {
      const previous = await db.from("program_payment_terms").select("*").eq("id", body.operationId).eq("program_id", programId).eq("student_profile_id", studentId).maybeSingle();
      if (previous.error) throw previous.error;
      if (previous.data) {
        if (!(previous.data as import("@/lib/programs/re-enrollment-server").ReturnTerms).returning_enrollment_id || !previous.data.enrollment_request_id) throw new Error("This is not a return invitation.");
        const current = await db.from("enrollment_requests").select("payment_terms_id").eq("id", previous.data.enrollment_request_id).single();
        if (current.error || current.data.payment_terms_id !== previous.data.id || ["superseded", "cancelled", "ended"].includes(previous.data.status)) throw new Error("This invitation has changed. Open Applications to review it.");
        terms = previous.data;
      }
    }
    if (!terms) {
      const preview = await returnInvitationPreview(db, programId, studentId);
      if (body.action === "preview") {
        const { fingerprint, studentName, month, timeZone, monthlyCents, isPaid, supportedMonthly, tracks, coverage, balanceCents } = preview;
        return Response.json({ fingerprint, studentName, month, timeZone, monthlyCents, isPaid, supportedMonthly, tracks, coverage, balanceCents }, { headers });
      }
      if (body.confirmed !== true || !uuid(body.operationId) || body.fingerprint !== preview.fingerprint) throw new Error("The enrollment or billing changed. Review the invitation again.");
      const trackIds = Array.isArray(body.trackIds) ? [...new Set(body.trackIds)] : [];
      if (trackIds.some(id => !uuid(id) || !preview.tracks.some(t => t.id === id)) || (preview.tracks.length && !trackIds.length)) throw new Error("Choose valid class sections.");
      if (preview.coverage.length && body.coverageReviewed !== true) throw new Error("Review the previous coverage before choosing the return-month payment.");
      const waived = body.waived === true || !preview.isPaid;
      if (!waived && !preview.supportedMonthly) throw new Error("Return invitations currently support calendar-month tuition or a waived place. Review this class's other pricing separately.");
      if (!waived && (!Number.isSafeInteger(body.monthlyCents) || body.monthlyCents < 50 || body.monthlyCents > 1_000_000 || !Number.isSafeInteger(body.firstMonthCents) || body.firstMonthCents < 0 || body.firstMonthCents > 1_000_000 || (body.firstMonthCents > 0 && body.firstMonthCents < 50))) throw new Error("Enter valid monthly and return-month tuition.");
      if (!waived && preview.coverage.length && body.firstMonthCents !== 0) throw new Error("This month already has billing coverage. Use $0 for the return invitation; adjust or settle the existing bill separately.");
      const opening = waived ? null : parseOpeningTuition({ month: preview.month, amountCents: body.firstMonthCents, settlement: body.firstMonthCents === 0 ? "waiver" : "due" });
      if (opening) openingTuitionPlan(opening, body.monthlyCents, preview.timeZone, new Date(), !program.data.is_ongoing && program.data.billing_end_behavior === "fixed_months" ? program.data.billing_duration_months ?? program.data.duration_months : null, false);
      const requestRow = { ...(preview.enrollmentRequest ?? {}), id: preview.requestId ?? randomUUID(), mosque_id: program.data.mosque_id, program_id: programId, student_profile_id: studentId, parent_profile_id: preview.parentId, payment_terms_id: preview.expectedTermsId } as Database["public"]["Tables"]["enrollment_requests"]["Row"];
      terms = await createApprovedPaymentTerms(db, { enrollmentRequest: requestRow, program: program.data, actorProfileId: user.id,
        paymentType: "monthly", priceMonthlyCents: waived ? 0 : body.monthlyCents, paymentBypassed: waived, openingTuition: opening,
        note: "Return invitation. Earlier balances remain separate; enrollment awaits family confirmation.",
        returnInvitation: { enrollmentId: preview.enrollmentId, operationId: body.operationId, trackIds: trackIds as string[], context: { ...preview.context, month: preview.month, timeZone: preview.timeZone, coverage: preview.coverage, balanceCents: preview.balanceCents, schedule: { trackIds, trackNames: preview.tracks.filter(track => trackIds.includes(track.id)).map(track => track.name) } } },
      });
    }
    const mosque = await db.from("mosques").select("slug").eq("id", program.data.mosque_id).single();
    if (mosque.error) throw new Error("Invitation saved. Its notification could not be prepared; retry to send it.");
    const path = `/registration/${terms.enrollment_request_id}`, href = getTenantAppUrl(mosque.data.slug, path);
    const recipient = terms.parent_profile_id ?? studentId;
    const message = `${program.data.title}\nReview your return terms and complete re-enrollment to rejoin.`;
    let notificationWarning: string | null = null;
    try {
      await sendProfileNotificationEmails(db, [recipient], { eventKey: `return-invited:${terms.id}`, category: "applications", subject: `Invitation to return · ${program.data.title}`, title: "Invitation to return", message, preview: "Complete re-enrollment to rejoin.", action: { label: "Complete re-enrollment", href } });
      await sendPushNotification(db, { recipientProfileIds: [recipient], title: `Invitation to return · ${program.data.title}`, body: "Review your terms and complete re-enrollment.", url: `/m/${mosque.data.slug}${path}`, category: "applications", tag: `return-invited:${terms.id}` });
    } catch (error) {
      notificationWarning = "Invitation saved. Email delivery could not be confirmed. You can share the registration link.";
      await logServerError(db, { source: "programs.students.invite-back.notification", message: error instanceof Error ? error.message : "Notification failed", context: { programId, studentId, termsId: terms.id } });
    }
    return Response.json({ invited: true, registrationUrl: href, notificationWarning }, { headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not prepare the return invitation.";
    await logServerError(db, { source: "programs.students.invite-back", message, context: { programId, studentId } }).catch(() => {});
    const pending=error instanceof Error && error.name === "PendingReturnTuitionError" && "month" in error;
    return Response.json({ error: message, ...(pending?{code:"pending_tuition_change",month:error.month}:{}) }, { status: 409, headers });
  }
}
