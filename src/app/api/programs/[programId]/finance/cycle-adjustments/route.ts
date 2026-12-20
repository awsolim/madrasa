import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { requireProgramFinanceAccess } from "@/lib/finance/auth";
import { applyCycleAdjustment, previewCycleAdjustments } from "@/lib/finance/cycle-adjustment-server";
import { logServerError } from "@/lib/monitoring/log-error";
import { assertNoScheduleChange } from "@/lib/programs/schedule-changes";

export const runtime = "nodejs";
export const maxDuration = 60;
const uuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export async function POST(request: Request, { params }: { params: Promise<{ programId: string }> }) {
  const headers = { "Cache-Control": "private, no-store" };
  const db = createSupabaseServiceClient();
  try {
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
    if (!token) return Response.json({ error: "Sign in required." }, { status: 401, headers });
    const { data: { user }, error } = await db.auth.getUser(token);
    if (error || !user) return Response.json({ error: "Sign in required." }, { status: 401, headers });
    const { programId } = await params;
    const access = await requireProgramFinanceAccess(db, programId, user.id);
    if (!access.ok) return Response.json({ error: access.error }, { status: access.status, headers });
    const body = await request.json();
    if (!body || !uuid(body.studentProfileId) || (body.requestId !== undefined && !uuid(body.requestId))) return Response.json({ error: "Choose a student." }, { status: 400, headers });
    if (body.action === "preview") {
      const result = await previewCycleAdjustments(db, programId, body.studentProfileId, body.requestId);
      return Response.json({ choices: result.choices, warnings: result.warnings, previous: result.previous }, { headers });
    }
    if (body.action !== "confirm" || body.confirmed !== true) return Response.json({ error: "Review and confirm this payment exception first." }, { status: 400, headers });
    let operation;
    if (uuid(body.operationId)) {
      const result = await db.from("program_cycle_adjustments").select("*").eq("id", body.operationId).eq("program_id", programId).eq("student_profile_id", body.studentProfileId).single();
      if (result.error) throw new Error("This payment change could not be found.");
      operation = result.data;
      if (operation.status !== "processing") return Response.json({ status: operation.status }, { headers });
    } else {
      if (!["waiver", "external"].includes(body.kind) || typeof body.reason !== "string" || body.reason.trim().length < 3 || body.reason.trim().length > 500) return Response.json({ error: "Enter a reason (3–500 characters)." }, { status: 400, headers });
      if (body.kind === "external" && (typeof body.receivedOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.receivedOn) || !Number.isFinite(Date.parse(body.receivedOn)) || new Date(body.receivedOn).toISOString().slice(0, 10) !== body.receivedOn || body.receivedOn > new Date().toISOString().slice(0, 10))) return Response.json({ error: "Enter the date the masjid received this payment." }, { status: 400, headers });
      const preview = await previewCycleAdjustments(db, programId, body.studentProfileId, body.requestId);
      const choice = preview.choices.find(c => c.key === body.key && c.fingerprint === body.fingerprint);
      if (!choice) return Response.json({ error: "The payment preview changed. Reopen it before confirming." }, { status: 409, headers });
      if (choice.target === "next") await assertNoScheduleChange(db, programId, body.studentProfileId);
      if (body.kind === "external" && choice.target !== "invoice") return Response.json({ error: "External payments can only settle an issued, unpaid invoice." }, { status: 409, headers });
      const { data, error } = await db.from("program_cycle_adjustments").insert({
        program_id: programId, student_profile_id: body.studentProfileId, actor_profile_id: user.id,
        target_key: choice.key, target: choice.target, kind: body.kind, month: choice.month,
        amount_cents: choice.amountCents, currency: choice.currency, period_start: choice.periodStart, period_end: choice.periodEnd,
        reason: body.reason.trim(), received_on: body.kind === "external" ? body.receivedOn : null,
        enrollment_request_id: choice.requestId, stripe_subscription_id: choice.subscriptionId,
        stripe_account_id: preview.accountId, stripe_invoice_id: choice.invoiceId,
      }).select("*").single();
      if (error || !data) throw new Error(error?.code === "23505" ? "A change already exists for this payment. Reopen to check it." : "Payment exceptions are unavailable. Apply the migration before using this feature.");
      operation = data;
    }
    await applyCycleAdjustment(db, operation);
    return Response.json({ status: operation.target === "invoice" ? "applied" : "scheduled" }, { headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not confirm the payment change. Reopen to check its status before retrying.";
    await logServerError(db, { source: "finance.cycle-adjustment", message }).catch(() => {});
    return Response.json({ error: message }, { status: 409, headers });
  }
}
