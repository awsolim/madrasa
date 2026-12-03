"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { PageTitleBar } from "@/components/layout/page-title-bar";
import { EmptyState } from "@/components/data/empty-state";
import { useSessionUserId } from "@/hooks/use-notification-counts";
import { loadCachedSession } from "@/lib/client-cache";
import { useCachedQuery } from "@/lib/query-cache";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { billingMonth, billingMonthOptions, validBillingMonth } from "@/lib/finance/billing-month";
import { programReports, reportBackTarget, type ProgramReportType, type ReportAccess } from "@/lib/reports/program-report";
import { cn } from "@/lib/utils";

type Preview = { title: string; rowCount: number; note: string; emptyMessage: string; columns: Array<{ key: string; title: string }>; rows: Array<Record<string, string | number | null>> };
async function requestReport(programId: string, query: string, preview = false) {
  const session = await loadCachedSession();
  if (!session) throw new Error("Please sign in again.");
  const response = await fetch(`/api/programs/${programId}/exports?${query}${preview ? "&format=preview" : ""}`, { headers: { authorization: `Bearer ${session.access_token}` }, signal: AbortSignal.timeout(45_000), cache: "no-store" });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || "Could not prepare report. Try again.");
  }
  return response;
}

function ProgramExportsData({ slug, programId }: { slug: string; programId: string }) {
  const searchParams = useSearchParams();
  const viewer = useSessionUserId();
  const initialType = searchParams.get("type");
  const [selectedType, setSelectedType] = useState<ProgramReportType>(programReports.some(report => report.id === initialType) ? initialType as ProgramReportType : "students");
  const [scope, setScope] = useState("active");
  const [stage, setStage] = useState("all");
  const [month, setMonth] = useState("");
  const [busy, setBusy] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloaded, setDownloaded] = useState(false);
  const [now] = useState(Date.now);
  const { data, error, refetch } = useCachedQuery(viewer ? `program-report-access:${slug}:${programId}:${viewer}` : null, async () => {
    const db = createSupabaseBrowserClient();
    const mosque = await db.from("mosques").select("id").eq("slug", slug).maybeSingle();
    if (mosque.error || !mosque.data) throw new Error("Could not load masjid.");
    const [program, students, applications, finances] = await Promise.all([
      db.from("programs").select("id,title,start_date,created_at,schedule_timezone").eq("id", programId).eq("mosque_id", mosque.data.id).maybeSingle(),
      db.rpc("can_view_program_student_records", { check_program_id: programId }),
      db.rpc("can_view_program_applications", { check_program_id: programId }),
      db.rpc("can_manage_program_finances", { check_program_id: programId }),
    ]);
    if (program.error || !program.data || students.error || applications.error || finances.error) throw new Error("Could not verify report access. Try again.");
    return { program: program.data, access: { student_records: Boolean(students.data), applications: Boolean(applications.data), finance: Boolean(finances.data) } as Record<ReportAccess, boolean> };
  }, { persist: false });
  const available = programReports.filter(report => data?.access[report.access]);
  const selected = available.find(report => report.id === selectedType) ?? available[0];
  const query = new URLSearchParams({ type: selected?.id ?? selectedType, scope, stage, ...(month && selected?.id === "payment_history" ? { month } : {}) }).toString();
  const { data: preview, error: previewError, refetch: refreshPreview } = useCachedQuery<Preview>(viewer && selected ? `program-report-preview:${programId}:${viewer}:${query}` : null, async () => (await requestReport(programId, query, true)).json(), { persist: false, staleTimeMs: 15_000 });
  const currentMonth = billingMonth(now, data?.program.schedule_timezone || "UTC");
  const startMonth = data?.program.start_date?.slice(0, 7) || data?.program.created_at?.slice(0, 7) || currentMonth;
  const months = billingMonthOptions(validBillingMonth(startMonth) && startMonth <= currentMonth ? startMonth : currentMonth, currentMonth);
  const monthLabel = (value: string) => new Date(`${value}-15T12:00:00Z`).toLocaleDateString("en-CA", { month: "long", year: "numeric", timeZone: "UTC" });

  async function download() {
    if (busy || !selected) return;
    setBusy(true); setDownloadError(null); setDownloaded(false);
    try {
      const response = await requestReport(programId, query);
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ?? "class-report.xlsx";
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setDownloaded(true);
    } catch (error) { setDownloadError(error instanceof Error ? error.message : "Could not download report."); }
    finally { setBusy(false); }
  }
  const controlClass = "min-h-11 w-full rounded-md border border-[#CBD8D1] bg-white px-3 text-sm text-[#26323A] focus-visible:outline-2 focus-visible:outline-[#17624F]";
  if (error) return <EmptyState title="Could not load reports" text={error} onRetry={() => void refetch()} />;
  if (!data) return <p role="status" className="flex items-center gap-2 p-5 text-sm text-[#657178]"><Spinner />Loading reports…</p>;
  return <section className="mx-auto max-w-4xl space-y-6 px-4 pb-28 pt-5 text-[#26323A]">
    <h2 className="text-xl font-semibold leading-7">{data.program.title}</h2>
    {!available.length ? <EmptyState title="No reports available" text="Report access has not been enabled for your account." /> : <>
      <div className="divide-y divide-[#DBE4DF] border-y border-[#DBE4DF]" role="radiogroup" aria-label="Report">
        {available.map(report => <label key={report.id} className={cn("flex min-h-16 cursor-pointer items-center gap-3 border-l-[3px] px-3 py-3 transition-colors active:bg-[#DEEAE3]", selected?.id === report.id ? "border-[#17624F] bg-[#F2F6F3]" : "border-transparent hover:bg-[#F7F9F8]")}>
          <input type="radio" name="program-report" value={report.id} checked={selected?.id === report.id} onChange={() => { setSelectedType(report.id); setDownloadError(null); setDownloaded(false); }} className="h-4 w-4 shrink-0 accent-[#17624F] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F]" />
          <span><span className="block text-base font-semibold">{report.title}</span><span className="mt-1 block text-sm leading-5 text-[#657178]">{report.description}</span></span>
        </label>)}
      </div>
      <div className="max-w-sm">
        {selected?.id === "students" || selected?.id === "finance_summary" ? <label className="grid gap-2 text-sm font-medium">Students<select aria-label="Enrollment filter" value={scope} onChange={event => { setScope(event.target.value); setDownloaded(false); }} className={controlClass}><option value="active">Active students</option><option value="all">All enrollment records</option></select></label> : selected?.id === "applications" ? <label className="grid gap-2 text-sm font-medium">Status<select aria-label="Application status" value={stage} onChange={event => { setStage(event.target.value); setDownloaded(false); }} className={controlClass}>{[["all","All applications"],["pending","Needs review"],["awaiting","Awaiting enrollment"],["enrolled","Enrolled"],["waitlisted","Waitlisted"],["rejected","Declined"],["cancelled","Cancelled"]].map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label> : <label className="grid gap-2 text-sm font-medium">Payment period<select aria-label="Payment period" value={month} onChange={event => { setMonth(event.target.value); setDownloaded(false); }} className={controlClass}><option value="">All recorded payments</option>{months.map(month => <option key={month} value={month}>{monthLabel(month)}</option>)}</select></label>}
      </div>
      <div className="space-y-3 border-t border-[#DBE4DF] pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3"><p role="status" className="text-sm font-medium text-[#52616A]">{previewError ? "Preview unavailable" : preview ? `${preview.rowCount} ${preview.rowCount === 1 ? "record" : "records"}` : <span className="flex items-center gap-2"><Spinner />Loading preview…</span>}</p><button type="button" onClick={() => void download()} disabled={busy || !preview?.rowCount || Boolean(previewError)} className="press-feedback inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-[#17624F] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#104B3C] active:bg-[#0B392D] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F] disabled:cursor-not-allowed disabled:bg-[#DDE7E1] disabled:text-[#657178]">{busy ? <><Spinner />Preparing…</> : "Download Excel"}</button></div>
        {previewError ? <p role="alert" className="text-sm text-[#A5382D]">Couldn’t load the report. <button type="button" onClick={() => void refreshPreview()} className="min-h-10 font-semibold underline">Try again</button></p> : preview?.rowCount === 0 ? <p className="py-4 text-sm text-[#657178]">{preview.emptyMessage}</p> : preview ? <div className="overflow-x-auto"><table className="w-full min-w-[460px] text-left text-sm"><caption className="sr-only">First five records</caption><thead className="border-b border-[#CDDAD2] bg-[#F1F5F2]"><tr>{preview.columns.map(column => <th key={column.key} className="px-3 py-3 font-semibold">{column.title}</th>)}</tr></thead><tbody className="divide-y divide-[#E3EAE6]">{preview.rows.map((row,index) => <tr key={index}>{preview.columns.map(column => <td key={column.key} className="max-w-64 break-words px-3 py-3">{row[column.key] ?? "—"}</td>)}</tr>)}</tbody></table>{preview.rowCount > 5 ? <p className="mt-2 text-xs text-[#657178]">First 5 shown. The download includes all {preview.rowCount} records.</p> : null}</div> : null}
        {downloadError ? <p role="alert" className="text-sm text-[#A5382D]">{downloadError}</p> : downloaded ? <p role="status" className="text-sm text-[#17624F]">Report downloaded.</p> : null}
      </div>
    </>}
  </section>;
}

function Spinner() { return <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent" />; }

export function ProgramExportsPage({ slug, programId, mode }: { slug: string; programId: string; mode: "teacher" | "admin" }) {
  const searchParams = useSearchParams();
  const back = reportBackTarget(slug, programId, mode, searchParams.get("from"));
  return <><PageTitleBar title="Reports" backHref={back.href} backLabel={back.label} tone="teal" /><div className="relative z-10 min-h-[calc(100vh-260px)] -mt-[172px] overflow-hidden rounded-t-[34px] bg-white"><ProgramExportsData slug={slug} programId={programId} /></div></>;
}
