"use client";

import { useMemo, useState } from "react";
import type { BillingApplicantRow, FinanceEnrollmentRow } from "@/components/data/program-finances-data";
import type { BillingCheck } from "@/lib/finance/billing-check";
import { billingMonth, billingMonthOptions, validBillingMonth } from "@/lib/finance/billing-month";
import { checkRecordedBillingMonth } from "@/lib/finance/recorded-billing-month";
import type { Database } from "@/lib/supabase/types";
import { getCachedSessionSnapshot, loadCachedSession } from "@/lib/client-cache";
import { useCachedQuery } from "@/lib/query-cache";
import { useRefreshOnReturn } from "@/hooks/use-refresh-on-return";
import { cn } from "@/lib/utils";
import { PaymentReminderDialog } from "@/components/data/payment-reminder-dialog";
import { simpleBillingStatus } from "@/lib/finance/simple-billing-status";

type Program = Database["public"]["Tables"]["programs"]["Row"];
type CheckResponse = { checks: Record<string, BillingCheck>; checkedAt: string; month: string };
type Filter = "all" | "paid" | "unpaid" | "check" | "applicants";

export function BillingRoster({ program, rows, applicants = [], onOpenApplication, onOpenStudent, onRefreshRows }: {
  program: Program; rows: FinanceEnrollmentRow[]; applicants?: BillingApplicantRow[]; onOpenApplication?: (requestId: string) => void; onOpenStudent: (row: FinanceEnrollmentRow, check: BillingCheck) => void; onRefreshRows: () => Promise<void>;
}) {
  const timezone = program.schedule_timezone || "UTC";
  const [selectedMonth, setSelectedMonth] = useState(() => billingMonth(Date.now(), timezone));
  const [currentMonth] = useState(() => billingMonth(Date.now(), timezone));
  const [search, setSearch] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [checkFailure, setCheckFailure] = useState<string | null>(null);
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [reminderMessage, setReminderMessage] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const viewerId = getCachedSessionSnapshot()?.user.id;
  const { data, error, refetch } = useCachedQuery<CheckResponse>(viewerId ? `billing-month:${program.id}:${viewerId}:${selectedMonth}` : null, async () => {
    try {
      const session = await loadCachedSession();
      if (!session) throw new Error("Please sign in again.");
      const response = await fetch(`/api/programs/${program.id}/finance/billing-check`, { method: "POST", headers: { authorization: `Bearer ${session.access_token}`, "content-type": "application/json" }, body: JSON.stringify({ month: selectedMonth }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not check payments.");
      setCheckFailure(null);
      return result as CheckResponse;
    } catch (error) {
      setCheckFailure("Payment checks could not be refreshed.");
      throw error;
    }
  }, { persist: false });
  useRefreshOnReturn(true, refetch);
  const snapshot = data?.month === selectedMonth ? data : undefined;
  const checking = !snapshot && !error;
  const firstMonth = program.start_date?.slice(0, 7) || (program.created_at ? billingMonth(program.created_at, timezone) : currentMonth);
  const months = billingMonthOptions(validBillingMonth(firstMonth) && firstMonth <= currentMonth ? firstMonth : currentMonth, currentMonth);
  const monthLabel = (value: string) => new Date(`${value}-15T12:00:00Z`).toLocaleDateString("en-CA", { timeZone: timezone, month: "short", year: "numeric" });
  const entries = useMemo(() => rows.filter(row => {
    if (selectedMonth !== currentMonth || row.enrollment.status === "active") return true;
    const linked = row.subscription?.stripe_subscription_id || row.paymentTermsHistory?.some(terms => terms.stripe_subscription_id);
    if (!linked) return false;
    const live = checkFailure ? undefined : snapshot?.checks[row.enrollment.student_profile_id];
    // Closed registrations belong in history unless money is still owed.
    // Keep an uncertain linked account visible until its balance is verified.
    return !live || live.bills.length > 0;
  }).map(row => {
    const recorded = checkRecordedBillingMonth(row, program.is_paid, selectedMonth, timezone);
    const live = checkFailure ? undefined : snapshot?.checks[row.enrollment.student_profile_id];
    const linked = row.subscription?.stripe_subscription_id || row.paymentTermsHistory?.some(terms => terms.stripe_subscription_id);
    let check: BillingCheck = linked
      ? live ?? { group: "review", label: "Could not verify", explanation: "The linked Stripe subscription has not been checked. Refresh before treating this student as in order.", bills: [], checkedAt: "" }
      : recorded;
    if (live?.applicable === false) {
      check = recorded.group === "current" || row.enrollment.status === "active" ? recorded : live;
    }
    return { row, check };
  }).filter(entry => entry.check.applicable !== false), [checkFailure, snapshot, selectedMonth, currentMonth, program.is_paid, rows, timezone]);
  const awaiting = selectedMonth === currentMonth ? applicants : [];
  const matchingEntries=entries.filter(({row})=>`${row.student?.full_name ?? ""} ${row.parent?.full_name ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b)=>(a.row.student?.full_name || "Student").localeCompare(b.row.student?.full_name || "Student"));
  const matchingApplicants=awaiting.filter(row=>`${row.student?.full_name ?? ""} ${row.parent?.full_name ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b)=>(a.student?.full_name || "Student").localeCompare(b.student?.full_name || "Student"));
  const filteredEntries = matchingEntries.filter(entry => filter === "all" || simpleBillingStatus(entry.check).tone === filter);
  const filteredApplicants = filter === "all" || filter === "applicants" ? matchingApplicants : [];
  const totals = matchingEntries.reduce((counts, entry) => {
    counts[simpleBillingStatus(entry.check).tone] += 1;
    return counts;
  }, { paid: 0, unpaid: 0, check: 0 });
  const filters: Array<{ value: Filter; label: string; count: number; color: string }> = [
    { value: "all", label: "All", count: matchingEntries.length + matchingApplicants.length, color: "text-[#52616A]" },
    { value: "paid", label: "In order", count: totals.paid, color: "text-[#17653B]" },
    { value: "unpaid", label: "Overdue", count: totals.unpaid, color: "text-[#AD2922]" },
    { value: "check", label: "Check", count: totals.check, color: "text-[#815B13]" },
    { value: "applicants", label: "Not enrolled", count: matchingApplicants.length, color: "text-[#815B13]" },
  ];
  const canRemind = !checking && (filteredEntries.some(entry => entry.check.bills.length) || filteredApplicants.length > 0);
  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    try { await Promise.all([refetch(), onRefreshRows()]); } finally { setRefreshing(false); }
  }
  return <div className="space-y-2">
    <div className="flex items-center justify-between gap-2">
      <select aria-label="Billing month" value={selectedMonth} onChange={event => setSelectedMonth(event.target.value)} className="min-h-11 min-w-0 flex-1 rounded-md border border-[#D6DCE0] bg-white px-2 text-sm font-semibold text-[#26323A] focus-visible:outline-2 focus-visible:outline-[#17624F]">{months.map(month => <option key={month} value={month}>{monthLabel(month)}</option>)}</select>
      <button type="button" disabled={refreshing || checking} onClick={() => void refresh()} aria-label={refreshing ? "Refreshing payments" : "Refresh payments"} title={snapshot ? "Last checked " + new Date(snapshot.checkedAt).toLocaleString("en-CA", { timeZone: timezone }) : "Refresh payments"} className="press-feedback flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-[#52616A] hover:bg-[#EEF3F2] focus-visible:outline-2 focus-visible:outline-[#17624F] disabled:opacity-40">
        <svg viewBox="0 0 24 24" className={cn("h-5 w-5", refreshing && "animate-spin")} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.1 8a7 7 0 0 1 11.6-2L20 9M4 15l2.3 3A7 7 0 0 0 17.9 16" /></svg>
      </button>
    </div>
    <div className="flex items-center gap-2">
      <input aria-label="Search student or parent" placeholder="Search students" value={search} onChange={event => setSearch(event.target.value)} className="min-h-11 min-w-0 flex-1 rounded-md border border-[#D6DCE0] bg-[#F8FAFB] px-3 text-sm focus-visible:outline-[#17624F]" />
      {canRemind ? <button type="button" aria-label="Send payment reminders" onClick={() => setRemindersOpen(true)} className="press-feedback min-h-11 shrink-0 rounded-md bg-[#17624F] px-3 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F]">Send reminders</button> : null}
    </div>
    {!checking ? <div aria-label="Monthly payment totals" className="flex flex-wrap items-center gap-x-3 border-b border-[#E3E8E6] text-xs font-medium">
      {filters.filter(tab => tab.count > 0 || tab.value === filter || tab.value === "all" || tab.value === "paid" || tab.value === "unpaid").map(tab => <button key={tab.value} type="button" aria-pressed={filter === tab.value} onClick={() => setFilter(tab.value)} className={cn("press-feedback min-h-11 border-b-2 px-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F]", tab.color, filter === tab.value ? "border-current font-bold" : "border-transparent hover:border-current")}><strong className="tabular-nums">{tab.count}</strong> {tab.label}</button>)}
    </div> : null}
    {reminderMessage ? <p role="status" className="text-sm text-[#52616A]">{reminderMessage}</p> : null}
    {remindersOpen ? <PaymentReminderDialog programId={program.id} studentIds={filteredEntries.filter(e => e.check.bills.length).map(e => e.row.enrollment.student_profile_id)} requestIds={filteredApplicants.map(e=>e.request.id)} month={selectedMonth} timeZone={timezone} onClose={() => setRemindersOpen(false)} onSent={setReminderMessage} /> : null}
    {error || checkFailure ? <p role="status" className="text-sm text-[#845A1E]">Couldn’t refresh payments. Try again.</p> : null}
    {checking ? <div role="status" aria-busy="true" aria-label="Checking payments" className="flex justify-center py-10 text-[#17624F]"><svg viewBox="0 0 24 24" className="h-7 w-7 animate-spin" fill="none" aria-hidden><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" opacity="0.2" /><path d="M12 3a9 9 0 0 1 9 9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" /></svg><span className="sr-only">Checking payments…</span></div> : <div className="space-y-1" aria-label="Student payment list">
      {filteredEntries.map(({row,check})=><BillingRow key={row.enrollment.id} name={row.student?.full_name || "Student"} {...simpleBillingStatus(check)} onClick={()=>onOpenStudent(row,check)} />)}
      {filteredApplicants.map(row=><BillingRow key={`application:${row.request.id}`} name={row.student?.full_name || "Student"} label="Enrollment incomplete" tone="check" onClick={()=>onOpenApplication?.(row.request.id)} />)}
      {!filteredEntries.length && !filteredApplicants.length ? <p className="py-8 text-center text-sm text-[#657178]">{search?"No matching students.":filter === "all" ? "No students for this month." : "No students in this list."}</p>:null}
    </div>}
  </div>;
}

function BillingRow({name,label,tone,onClick}:{name:string;label:string;tone:"paid"|"unpaid"|"check";onClick:()=>void}) {
  return <button type="button" onClick={onClick} className={cn("press-feedback grid min-h-16 w-full grid-cols-[minmax(0,1fr)_auto_12px] items-center gap-3 border-l-4 px-3 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F]",tone==="paid"?"border-[#21834C] bg-[#F2F8F3]":tone==="unpaid"?"border-[#C43A31] bg-[#FFF3F1]":"border-[#B58122] bg-[#FFF9EB]")}>
    <span className="break-words text-sm font-semibold text-[#26323A]">{name}</span>
    <span className={cn("max-w-[130px] text-right text-sm font-bold",tone==="paid"?"text-[#17653B]":tone==="unpaid"?"text-[#AD2922]":"text-[#815B13]")}>{label}</span>
    <svg viewBox="0 0 16 16" className="h-4 w-3 text-[#66766E]" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden><path d="m6 3 5 5-5 5" /></svg>
  </button>;
}
