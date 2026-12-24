"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { loadCachedSession } from "@/lib/client-cache";
import { useHideMobileChromeWhileMounted, useModalFocusTrap } from "@/hooks/use-modal-behavior";
import { invalidatePrivateSnapshots, invalidateQueryPrefix } from "@/lib/query-cache";
import { billingMonthOptions } from "@/lib/finance/billing-month";
import type { MonthTuitionPreview } from "@/lib/finance/month-tuition";
import { CycleAdjustmentDialog } from "./cycle-adjustment-dialog";

async function call(programId: string, body: object) {
  const session = await loadCachedSession();
  if (!session) throw new Error("Please sign in again.");
  const response = await fetch(`/api/programs/${programId}/finance/month-tuition`, { method: "POST", headers: { authorization: `Bearer ${session.access_token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(55000) });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || "Tuition could not be checked."), { operationId: result.operationId });
  return result;
}
export function MonthTuitionDialog({ programId, studentId, studentName, requestId, timeZone, onClose, onSaved, onCancelled }: {
  programId: string; studentId: string; studentName: string; requestId?: string; timeZone: string; onClose: () => void; onSaved: () => void; onCancelled?: () => void;
}) {
  const [preview, setPreview] = useState<MonthTuitionPreview | null>(null);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState(false);
  const [saved, setSaved] = useState(false);
  const [pendingId, setPendingId] = useState<string | undefined>();
  const [legacy, setLegacy] = useState(false);
  const [cancelReview, setCancelReview] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const loadVersion = useRef(0);
  const close = () => { if (!busy) onClose(); };
  useModalFocusTrap(ref, !legacy, close);
  useHideMobileChromeWhileMounted();
  const load = useCallback(async (month?: string) => {
    const version = ++loadVersion.current;
    setLoading(true); setError(null); setReview(false);
    try {
      const data = await call(programId, { action: "preview", studentProfileId: studentId, month }) as MonthTuitionPreview;
      if (version !== loadVersion.current) return;
      setPreview(data); setAmount((data.tuitionCents/100).toFixed(2)); setPendingId(data.pendingOperationId);
    } catch (error) { if (version === loadVersion.current) setError((error as Error).message); }
    finally { if (version === loadVersion.current) setLoading(false); }
  }, [programId, studentId]);
  useEffect(() => {
    const task = window.setTimeout(() => { void load(); }, 0);
    return () => { window.clearTimeout(task); };
  }, [load]);
  const cents = Math.round(Number(amount) * 100);
  const valid = amount.trim() !== "" && Number.isSafeInteger(cents) && cents >= 0 && cents <= 1_000_000 && (cents === 0 || cents >= 50);
  const refundNeeded = Boolean(preview && valid && cents < preview.paidCents);
  const smallRequest = Boolean(preview?.source === "subscription" && cents > preview.tuitionCents && cents-preview.tuitionCents < 50);
  const due = Math.max(0, cents-(preview?.paidCents ?? 0));
  const money = (value: number) => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(value/100);
  const monthName = (month: string) => new Date(`${month}-15T12:00:00Z`).toLocaleDateString("en-CA", { timeZone: "UTC", month: "long", year: "numeric" });
  async function save() {
    if (busy || !preview) return;
    setBusy(true); setError(null);
    try {
      await call(programId, { action: "confirm", confirmed: true, studentProfileId: studentId, month: preview.month, fingerprint: preview.fingerprint, amountCents: cents, reason, operationId: pendingId });
      invalidatePrivateSnapshots("student-activity:"); invalidatePrivateSnapshots(`payment-history:${programId}:`);
      setSaved(true);
    } catch (error) {
      const failure = error as Error & { operationId?: string };
      setError(failure.message); if (failure.operationId) setPendingId(failure.operationId);
    } finally {
      invalidateQueryPrefix(`billing-month:${programId}:`);
      onSaved();
      setBusy(false);
    }
  }
  async function cancelChange() {
    if (!pendingId || busy) return;
    setBusy(true); setError(null);
    try {
      const result = await call(programId, { action: "cancel", confirmed: true, studentProfileId: studentId, operationId: pendingId });
      invalidateQueryPrefix(`billing-month:${programId}:`); invalidatePrivateSnapshots("student-activity:");
      invalidatePrivateSnapshots(`payment-history:${programId}:`);
      if (result.status === "cancelled" && onCancelled) { onSaved(); onCancelled(); return; }
      setPendingId(undefined); setCancelReview(false); onSaved(); await load(preview?.month);
      if (result.status === "applied") setError("This change had already completed. Set a new monthly amount to revise it.");
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  if (legacy) return <CycleAdjustmentDialog programId={programId} studentId={studentId} studentName={studentName} requestId={requestId} timeZone={timeZone} onClose={() => { setLegacy(false); void load(preview?.month); }} onSaved={onSaved} />;
  return createPortal(<div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-[#26323A]/40 p-4"><div ref={ref} role="dialog" aria-modal="true" aria-labelledby="month-tuition-title" tabIndex={-1} className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-xl bg-white p-5 text-[#26323A] outline-none">
    <h2 id="month-tuition-title" className="text-lg font-semibold">Adjust month</h2><p className="mt-1 text-sm text-[#52616A]">{preview?.studentName || studentName}</p>
    {loading ? <p role="status" className="flex items-center gap-2 py-6"><span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-[#CDD7D2] border-t-[#17624F]" />Checking payments…</p>
      : saved ? <p role="status" className="my-6 font-medium text-[#17624F]">Tuition updated. Future monthly tuition is unchanged.</p>
      : pendingId ? <div className="my-5 space-y-3 text-sm"><p>{cancelReview ? "Cancel this unfinished change?" : `The ${preview ? monthName(preview.month) : "tuition"} change is unfinished.`}</p><p className="text-[#52616A]">{cancelReview ? "Existing bills stay due. Completed payments and credits are kept. Only an unpaid extra bill created by this change will be closed." : "Recheck to finish it, or cancel it before setting new return terms."}</p></div>
      : preview ? <div className="mt-5 space-y-4">
        <label className="block text-sm font-medium">Month<select aria-label="Tuition month" disabled={review || busy} value={preview.month} onChange={e => void load(e.target.value)} className="mt-1 min-h-11 w-full rounded-md border border-[#CDD7D2] bg-white px-3">{billingMonthOptions(preview.firstMonth,preview.currentMonth).map(month => <option key={month} value={month}>{monthName(month)}</option>)}</select></label>
        <div className="flex justify-between text-sm"><span>Already paid</span><strong>{money(preview.paidCents)}</strong></div>
        <label className="block text-sm font-medium">Tuition for this month ($)<input aria-label="Revised monthly tuition" disabled={review || busy} inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)} className="mt-1 min-h-11 w-full rounded-md border border-[#CDD7D2] px-3 text-base font-semibold focus-visible:outline-2 focus-visible:outline-[#17624F]" /></label>
        <div className="flex justify-between border-t border-[#DCE3DF] pt-3 text-sm"><span>Remaining to pay</span><strong className={due ? "text-[#A63F29]" : "text-[#17624F]"}>{valid ? money(due) : "—"}</strong></div>
        {refundNeeded ? <p role="alert" className="text-sm text-[#A63F29]">This is below the amount already paid. Use “Refund a payment” in the student file first.</p> : null}
        {smallRequest ? <p role="alert" className="text-sm text-[#A63F29]">An additional online payment must be at least $0.50.</p> : null}
        {!review ? <label className="block text-sm">Reason (optional)<input value={reason} maxLength={500} onChange={e=>setReason(e.target.value)} className="mt-1 min-h-11 w-full rounded-md border border-[#CDD7D2] px-3" /></label> : <p className="text-sm text-[#52616A]">{preview.source === "registration" ? "The family will review the revised amount before checkout." : "This changes this month only. Additional payment is requested, never charged automatically."}</p>}
      </div> : null}
    {error ? <p role="alert" className="mt-4 text-sm text-[#B42318]">{error}</p> : null}
    {error && !pendingId && !busy ? <button type="button" onClick={()=>void load(preview?.month)} className="press-feedback mt-2 min-h-10 text-sm font-medium text-[#17624F] underline underline-offset-2">Check current balance</button> : null}
    {!saved && !review && !pendingId ? <button type="button" disabled={busy || loading} onClick={()=>setLegacy(true)} className="press-feedback mt-5 min-h-10 text-left text-sm font-medium text-[#17624F] underline underline-offset-2">Waive a bill / record external payment</button> : null}
    <div className="mt-5 flex flex-wrap justify-end gap-2">
      {pendingId && !saved ? <button type="button" disabled={busy} onClick={()=>cancelReview ? void cancelChange() : setCancelReview(true)} className="press-feedback min-h-11 rounded-md px-3 text-sm font-semibold text-[#A63F29]">{cancelReview ? "Confirm cancellation" : "Cancel unfinished change"}</button> : null}
      {review && !saved ? <button type="button" disabled={busy} onClick={()=>setReview(false)} className="press-feedback min-h-11 rounded-md px-3 text-sm font-semibold">Back</button> : null}
      <button type="button" disabled={busy} onClick={close} className="press-feedback min-h-11 rounded-md px-3 text-sm font-semibold">{saved ? "Done" : "Close"}</button>
      {!saved && !loading && !cancelReview && (preview || pendingId) ? <button type="button" disabled={busy || (!pendingId && (!valid || refundNeeded || smallRequest || (cents === preview?.tuitionCents && !preview?.needsExactAgreement)))} onClick={()=> pendingId || review ? void save() : setReview(true)} className="press-feedback min-h-11 rounded-md bg-[#17624F] px-4 text-sm font-semibold text-white focus-visible:outline-2 disabled:opacity-40">{busy ? "Saving…" : pendingId ? "Recheck change" : review ? "Confirm change" : "Review change"}</button> : null}
    </div>
  </div></div>,document.body);
}
