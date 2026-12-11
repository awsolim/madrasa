import { recordFinanceAuditEvent } from "@/lib/finance/audit";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { logServerError } from "@/lib/monitoring/log-error";
import { expireApprovalCheckout } from "@/lib/finance/opening-tuition-server";

export const runtime = "nodejs";

type CancelRegistrationRequestBody = {
  reason?: string;
};

export async function POST(request: Request, { params }: { params: Promise<{ programId: string; requestId: string }> }) {
  try {
    const { programId, requestId } = await params;
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
    if (!token) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const body = (await request.json()) as CancelRegistrationRequestBody;
    const reason = body.reason?.trim() ?? "";

    const supabase = createSupabaseServiceClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser(token);
    if (userError || !user) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const { data: enrollmentRequest, error: requestError } = await supabase
      .from("enrollment_requests")
      .select("*")
      .eq("id", requestId)
      .eq("program_id", programId)
      .maybeSingle();
    if (requestError || !enrollmentRequest) {
      return Response.json({ error: requestError?.message ?? "This registration could not be found." }, { status: 404 });
    }

    const ownsRequest = enrollmentRequest.student_profile_id === user.id || enrollmentRequest.parent_profile_id === user.id;
    if (!ownsRequest) {
      return Response.json({ error: "You do not have access to this registration." }, { status: 403 });
    }

    if (enrollmentRequest.status !== "approved") {
      return Response.json({ error: "This application is no longer available to cancel." }, { status: 409 });
    }
    if (enrollmentRequest.admission_completed_at) {
      return Response.json({ error: "This registration has already been completed and can no longer be cancelled here." }, { status: 409 });
    }

    const expectedQuoteId = await expireApprovalCheckout(supabase, requestId);
    const { error: cancelError } = await supabase.rpc("cancel_application_registration", {
      p_request_id: requestId, p_actor_id: user.id, p_family: true,
      p_expected_terms_id: enrollmentRequest.payment_terms_id, p_expected_quote_id: expectedQuoteId,
      p_reason: reason ? `Cancelled by family: ${reason}` : "Cancelled by family.",
    });
    if (cancelError) throw cancelError;

    const { data: student } = await supabase.from("profiles").select("full_name, email").eq("id", enrollmentRequest.student_profile_id).maybeSingle();
    await recordFinanceAuditEvent(supabase, {
      programId,
      studentProfileId: enrollmentRequest.student_profile_id,
      actorProfileId: user.id,
      eventType: "registration_cancelled_by_family",
      summary: `Registration cancelled by family for ${student?.full_name || student?.email || "this student"}.${reason ? ` Reason: ${reason}` : ""}`,
      metadata: { enrollmentRequestId: requestId, reason: reason || null },
    });

    return Response.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not cancel registration.";
    await logServerError(createSupabaseServiceClient(), {
      source: "programs.applications.cancel-registration",
      message,
      context: { ...(await params) },
    });
    return Response.json({ error: message }, { status: 500 });
  }
}
