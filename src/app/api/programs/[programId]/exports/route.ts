import { requireProgramFinanceAccess } from "@/lib/finance/auth";
import { requireProgramStudentRecordAccess } from "@/lib/programs/auth";
import { recordFinanceAuditEvent } from "@/lib/finance/audit";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { logServerError } from "@/lib/monitoring/log-error";
import { validBillingMonth } from "@/lib/finance/billing-month";
import { programReports, populatedColumns, type ProgramReportType } from "@/lib/reports/program-report";
import { loadProgramReport } from "@/lib/reports/load-program-report";
import { buildReportWorkbook, reportTimeZone } from "@/lib/reports/workbook";

export const runtime = "nodejs";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };
const filename = (value: string) => value.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "class";

export async function GET(request: Request, { params }: { params: Promise<{ programId: string }> }) {
  try {
    const { programId } = await params;
    const url = new URL(request.url);
    const type = url.searchParams.get("type") ?? "students";
    const option = programReports.find(report => report.id === type);
    if (!option) return Response.json({ error: type === "finance_exceptions" ? "Use the Billing tab for verified payment standing." : "Unknown report." }, { status: 400, headers });
    const scope = url.searchParams.get("scope") ?? "active";
    const stage = url.searchParams.get("stage") ?? "all";
    const month = url.searchParams.get("month");
    if (!["active", "all"].includes(scope) || !["all", "pending", "awaiting", "enrolled", "waitlisted", "rejected", "cancelled"].includes(stage) || (month && !validBillingMonth(month))) return Response.json({ error: "Invalid report filters." }, { status: 400, headers });
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
    if (!token) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
    const db = createSupabaseServiceClient();
    const { data: { user }, error: authError } = await db.auth.getUser(token);
    if (authError || !user) return Response.json({ error: "Please sign in again." }, { status: 401, headers });
    const access = option.access === "finance" ? await requireProgramFinanceAccess(db, programId, user.id)
      : option.access === "applications" ? await db.rpc("can_view_program_applications", { check_program_id: programId, check_profile_id: user.id }).then(({ data, error }) => error ? { ok: false as const, status: 503, error: "Could not verify report access." } : data ? { ok: true as const } : { ok: false as const, status: 403, error: "Application access required." })
        : await requireProgramStudentRecordAccess(db, programId, user.id);
    if (!access.ok) return Response.json({ error: access.error }, { status: access.status, headers });
    const { data: program, error } = await db.from("programs").select("*").eq("id", programId).maybeSingle();
    if (error) throw new Error("Could not load class details. Try again.");
    if (!program) return Response.json({ error: "Class not found." }, { status: 404, headers });
    const report = await loadProgramReport(db, program, type as ProgramReportType, { scope: scope as "active" | "all", stage, month });
    if (url.searchParams.get("format") === "preview") {
      const columns = populatedColumns(report).filter(column => column.kind !== "link").slice(0, 4);
      return Response.json({ title: report.title, scope: report.scope, note: report.note, rowCount: report.rows.length, emptyMessage: report.emptyMessage,
        columns: columns.map(column => ({ key: column.key, title: column.title })),
        rows: report.rows.slice(0, 5).map(row => Object.fromEntries(columns.map(column => [column.key, (column.kind === "datetime" && row[column.key]) ? new Date(String(row[column.key])).toLocaleString("en-CA", { timeZone: reportTimeZone }) : row[column.key]]))),
      }, { headers });
    }
    const workbook = await buildReportWorkbook(report, program.title);
    await recordFinanceAuditEvent(db, { programId, actorProfileId: user.id, eventType: `export_${type}`, summary: `Downloaded ${report.title}.`, metadata: { exportType: type, rows: report.rows.length, scope, stage, month } });
    return new Response(new Uint8Array(workbook), { headers: { ...headers,
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${filename(program.title)}-${filename(report.title)}${month ? `-${month}` : ""}.xlsx"`,
    } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not prepare report.";
    await logServerError(createSupabaseServiceClient(), { source: "programs.exports", message, context: { ...(await params) } });
    return Response.json({ error: "Could not prepare a complete report. Please try again." }, { status: 503, headers });
  }
}
