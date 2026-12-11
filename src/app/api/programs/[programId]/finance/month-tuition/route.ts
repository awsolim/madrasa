import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { requireProgramFinanceAccess } from "@/lib/finance/auth";
import { readCycleAdjustments } from "@/lib/finance/cycle-adjustment-server";
import { applyMonthTuitionChange, cancelMonthTuitionChange, previewMonthTuition } from "@/lib/finance/month-tuition-server";
import { monthTuitionChange, type MonthTuitionPreview, type MonthTuitionChange } from "@/lib/finance/month-tuition";
import { billingMonthBounds } from "@/lib/finance/billing-month";
import { sendProfileNotificationEmails } from "@/lib/email/notifications";
import { sendPushNotification } from "@/lib/push/send-push";
import { getTenantAppUrl } from "@/lib/email/resend";
import { logServerError } from "@/lib/monitoring/log-error";
import type { CycleAdjustmentRecord } from "@/lib/finance/cycle-adjustment";
import type { Json } from "@/lib/supabase/types";

export const runtime = "nodejs";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
function publicPreview(s: MonthTuitionChange | Awaited<ReturnType<typeof previewMonthTuition>>): MonthTuitionPreview {
  const { source, month, firstMonth, currentMonth, tuitionCents, paidCents, monthlyCents, programTitle, studentName, fingerprint, needsExactAgreement } = s;
  return { source, month, firstMonth, currentMonth, tuitionCents, paidCents, monthlyCents, programTitle, studentName, fingerprint, needsExactAgreement };
}

async function notifyFamily(db: ReturnType<typeof createSupabaseServiceClient>, record: CycleAdjustmentRecord) {
  const latest = (await readCycleAdjustments(db, record.program_id, record.student_profile_id)).filter(r=>r.kind === "tuition" && r.month === record.month && r.status === "applied").sort((a,b)=>b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))[0];
  if (latest?.id !== record.id) return;
  // A parent may already have paid, or the teacher may have revised the month
  // again. Never send a retry of an obsolete amount from the old preview.
  const change = await previewMonthTuition(db, record.program_id, record.student_profile_id, record.month);
  const program = await db.from("programs").select("mosque_id").eq("id", record.program_id).single();
  if (program.error) throw new Error("The change was saved, but its notification needs retrying.");
  const [mosque, application, student] = await Promise.all([
    db.from("mosques").select("slug").eq("id", program.data.mosque_id).single(),
    change.requestId ? db.from("enrollment_requests").select("parent_profile_id").eq("id", change.requestId).maybeSingle() : Promise.resolve({ data: null, error: null }),
    db.from("profiles").select("account_type").eq("id", record.student_profile_id).single(),
  ]);
  if (mosque.error || application.error || student.error) throw new Error("The change was saved, but its notification needs retrying.");
  const parentId = application.data?.parent_profile_id;
  let recipient: string | null = student.data.account_type === "child" ? null : record.student_profile_id;
  if (parentId) {
    const link = await db.from("parent_child_links").select("id").eq("parent_profile_id", parentId).eq("child_profile_id", record.student_profile_id).eq("mosque_id", program.data.mosque_id).maybeSingle();
    if (link.error || !link.data) throw new Error("The change was saved. Family contact needs review before sending a notification.");
    recipient = parentId;
  }
  if (!recipient) throw new Error("The change was saved. No current parent contact could be verified.");
  const money = (cents: number) => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(cents/100);
  const month = new Date(`${record.month}-15T12:00:00Z`).toLocaleDateString("en-CA", { timeZone: "UTC", month: "long", year: "numeric" });
  const due = Math.max(0, change.tuitionCents-change.paidCents);
  const path = change.source === "registration" ? `/registration/${change.requestId}` : `/portal/classes/${record.program_id}/payments`;
  const title = due ? `${month} tuition updated` : `${month} tuition ${change.tuitionCents === 0 ? "waived" : "settled"}`;
  const detail = `${money(change.tuitionCents)} tuition${change.paidCents ? ` · ${money(change.paidCents)} already paid` : ""}${due ? ` · ${money(due)} remaining` : " · nothing remaining"}.`;
  await sendProfileNotificationEmails(db, [recipient], {
    eventKey: `month-tuition:${record.id}`, category: "billing_alerts", subject: `${title} · ${change.programTitle}`, title,
    preview: `${change.studentName}. ${detail}`, message: `${change.studentName} · ${change.programTitle}\n${detail}${change.source === "registration" ? "\nComplete registration to join. Your updated total is shown before checkout." : "\nFuture monthly tuition is unchanged."}`,
    action: { label: change.source === "registration" ? "Complete registration" : due ? "Review and pay" : "View payments", href: getTenantAppUrl(mosque.data.slug, path) },
  });
  await sendPushNotification(db, { recipientProfileIds: [recipient], title, body: `${change.studentName} · ${detail}`, url: `/m/${mosque.data.slug}${path}`, category: "billing_alerts", tag: `month-tuition:${record.id}` });
}

export async function POST(request: Request, { params }: { params: Promise<{ programId: string }> }) {
  const db = createSupabaseServiceClient();
  let operationId: string | undefined;
  try {
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
    if (!token) return Response.json({ error: "Sign in required." }, { status: 401, headers });
    const { data: { user }, error } = await db.auth.getUser(token);
    if (error || !user) return Response.json({ error: "Sign in required." }, { status: 401, headers });
    const { programId } = await params;
    const access = await requireProgramFinanceAccess(db, programId, user.id);
    if (!access.ok) return Response.json({ error: access.error }, { status: access.status, headers });
    const body = await request.json();
    if (!uuid(body?.studentProfileId)) return Response.json({ error: "Choose a student." }, { status: 400, headers });
    if (body.action === "preview") {
      const records = await readCycleAdjustments(db, programId, body.studentProfileId);
      const pending = records.find(r => r.kind === "tuition" && ["processing", "review"].includes(r.status));
      if (pending?.tuition_change) return Response.json({ ...publicPreview(pending.tuition_change as unknown as MonthTuitionChange), pendingOperationId: pending.id, pendingMonth: pending.month }, { headers });
      return Response.json(publicPreview(await previewMonthTuition(db, programId, body.studentProfileId, body.month)), { headers });
    }
    if (!["confirm", "cancel"].includes(body.action) || body.confirmed !== true) return Response.json({ error: "Review this month's change first." }, { status: 400, headers });
    let operation: CycleAdjustmentRecord;
    if (uuid(body.operationId)) {
      const result = await db.from("program_cycle_adjustments").select("*").eq("id", body.operationId).eq("program_id", programId).eq("student_profile_id", body.studentProfileId).eq("kind", "tuition").single();
      if (result.error) throw new Error("This tuition change could not be found.");
      operation = result.data;
    } else {
      if (body.action === "cancel") return Response.json({ error: "Choose an unfinished change." }, { status: 400, headers });
      const snapshot = await previewMonthTuition(db, programId, body.studentProfileId, body.month);
      if (snapshot.fingerprint !== body.fingerprint) return Response.json({ error: "Payments changed. Refresh this month before confirming." }, { status: 409, headers });
      const change = monthTuitionChange(snapshot, body.amountCents);
      const bounds = billingMonthBounds(change.month, change.timeZone);
      const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : "Tuition adjusted by the class director.";
      if (reason.length < 3 || reason.length > 500) return Response.json({ error: "Use a short reason (3–500 characters)." }, { status: 400, headers });
      const created = await db.rpc("begin_month_tuition_change", { p_program_id: programId, p_student_id: body.studentProfileId, p_actor_id: user.id,
        p_change: { ...change, periodStart: new Date(bounds.start*1000).toISOString(), periodEnd: new Date(bounds.end*1000).toISOString() } as unknown as Json, p_reason: reason });
      if (created.error || !created.data) throw new Error(created.error?.message || "The tuition change could not be prepared.");
      operation = created.data as unknown as CycleAdjustmentRecord;
    }
    operationId = operation.id;
    if (body.action === "cancel") {
      const status = await cancelMonthTuitionChange(db, operation, user.id);
      return Response.json({ status }, { headers });
    }
    await applyMonthTuitionChange(db, operation);
    await notifyFamily(db, operation);
    return Response.json({ status: "applied" }, { headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not confirm tuition. Recheck this change before trying again.";
    await logServerError(db, { source: "finance.month-tuition", message, context: { operationId: operationId ?? null } }).catch(() => {});
    return Response.json({ error: message, operationId }, { status: 409, headers });
  }
}
