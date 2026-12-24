import { timingSafeEqual } from "node:crypto";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { processClassLifecycle, notifyClassLifecycle } from "@/lib/programs/lifecycle";
import { logServerError } from "@/lib/monitoring/log-error";
import { maintainScheduleChanges, sendTransitionClarification } from "@/lib/programs/schedule-changes";
import { requireProgramEnrollmentAccess } from "@/lib/programs/auth";
import { requireProgramFinanceAccess } from "@/lib/finance/auth";
import { supportUuid } from "@/lib/support-view/uuid";
import { deliverScheduleResponses } from "@/lib/programs/schedule-response-delivery";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const expected = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!expected || !supplied || Buffer.byteLength(expected) !== Buffer.byteLength(supplied) || !timingSafeEqual(Buffer.from(expected), Buffer.from(supplied))) {
    return Response.json({ error: "Not authorized." }, { status: 401 });
  }
  const db = createSupabaseServiceClient();
  const body = await request.json().catch(() => null);
  if (body?.action === "clarify_schedule_transition") {
    if (body.confirmed !== true || typeof body.programId !== "string" || !supportUuid(body.programId) || typeof body.actorId !== "string" || !supportUuid(body.actorId) || !Array.isArray(body.changeIds) || !body.changeIds.length || body.changeIds.length > 2 || body.changeIds.some((id: unknown) => typeof id !== "string" || !supportUuid(id)) || new Set(body.changeIds).size !== body.changeIds.length) return Response.json({ error: "Confirm a class and up to two existing proposals." }, { status: 400 });
    for (const check of [requireProgramEnrollmentAccess, requireProgramFinanceAccess]) {
      const access = await check(db, body.programId, body.actorId);
      if (!access.ok) return Response.json({ error: access.error }, { status: access.status });
    }
    const results = [];
    for (const id of body.changeIds) {
      try { results.push({ id, ...await sendTransitionClarification(db, body.programId, id, body.actorId) }); }
      catch { results.push({ id, state: "failed", reason: "Email delivery needs review. Retry with the same proposal." }); }
    }
    return Response.json({ results });
  }
  const start = Date.now();
  await maintainScheduleChanges(db).catch(async error => {
    await logServerError(db,{source:"program.schedule-change.maintenance",message:error instanceof Error?error.message:"Schedule maintenance failed.",context:{}});
  });
  await deliverScheduleResponses(db).catch(async error => {
    await logServerError(db, { source: "program.schedule-response.notifications", message: error instanceof Error ? error.message : "Staff notifications failed.", context: {} });
  });
  // pg_cron owns access finalization independently of the web deployment.
  // This worker only resumes unfinished operations and delivers notifications.
  const { data: operations, error } = await db.from("program_lifecycle_operations").select("id,program_id,status")
    .or("status.eq.processing,and(status.neq.processing,notifications_sent_at.is.null,action.neq.archive)")
    .or(`lease_until.is.null,lease_until.lt.${new Date().toISOString()}`).order("created_at").limit(10);
  if (error) return Response.json({ error: "Could not read class operations." }, { status: 500 });
  let failed = 0;
  for (const op of operations ?? []) {
    if (Date.now() - start > 18000) break;
    try {
      if (op.status === "processing") {
        let result = await processClassLifecycle(db, op.id, op.program_id);
        while (!result.done && Date.now() - start < 18000) result = await processClassLifecycle(db, op.id, op.program_id);
        if (!result.done) continue;
      }
      await notifyClassLifecycle(db, op.id);
    } catch (error) {
      failed++;
      await logServerError(db, { source: "class.lifecycle.maintenance", message: error instanceof Error ? error.message : "Class update needs attention.", context: { operationId: op.id, programId: op.program_id } });
    }
  }
  return Response.json({ checked: operations?.length ?? 0, failed });
}
