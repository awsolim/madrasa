"use client";
import { useEffect, useRef, useState } from "react";
import { loadCachedSession } from "@/lib/client-cache";
import { paymentPeriod } from "@/lib/finance/payment-reminder";
import { paymentBillLabel, type PaymentBill, type PaymentBillDetails, type PaymentBillHistory } from "@/lib/finance/payment-history";
import { DurableReceiptLink } from "./durable-receipt-link";
import type { FinanceChargeRow } from "./student-record-file";

async function requestHistory<T>(programId: string, body: object, signal?: AbortSignal): Promise<T> {
  const session = await loadCachedSession();
  if (!session) throw new Error("Please sign in again.");
  const response = await fetch(`/api/programs/${programId}/finance/invoice-history`, { method: "POST", headers: { authorization: `Bearer ${session.access_token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not load payment history.");
  return result;
}
function Loading({ children }: { children: React.ReactNode }) {
  return <p role="status" className="flex items-center gap-2 py-3 text-sm text-[#657178]"><span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-[#CDDCD6] border-t-[#17624F]" />{children}</p>;
}
export function StudentPaymentHistory({ programId, studentId, timeZone, focusInvoiceId, financeEventId, receipts, version, onRemind, payerLabel = "Payer" }: {
  programId: string; studentId: string; timeZone: string; focusInvoiceId?: string | null; financeEventId?: string | null;
  receipts: FinanceChargeRow[]; version: number; onRemind: (invoiceId: string) => void;
  payerLabel?: string;
}) {
  const [history, setHistory] = useState<PaymentBillHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void requestHistory<PaymentBillHistory>(programId, { studentProfileId: studentId, financeEventId }, controller.signal).then(result => { setHistory(result); setError(null); }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [programId, studentId, financeEventId, version, refresh]);
  const focus = focusInvoiceId || history?.focusInvoiceId;
  const entries = [
    ...(history?.bills ?? []).map(bill => ({ kind: "bill" as const, bill, at: bill.createdAt })),
    ...receipts.filter(r => !r.stripeInvoiceId || !history?.bills.some(b => b.id === r.stripeInvoiceId)).map(receipt => ({ kind: "receipt" as const, receipt, at: receipt.createdAt })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return <section aria-label="Payment history" className="space-y-2">
    <h3 className="text-base font-semibold">Payment history</h3>
    {error ? <p role="alert" className="text-sm text-[#9B4429]">{error} <button type="button" onClick={() => { setHistory(null); setError(null); setRefresh(v => v + 1); }} className="press-feedback min-h-10 rounded-md px-2 underline underline-offset-2 focus-visible:outline-2">Try again</button></p> : !history ? <Loading>Loading bills…</Loading> : <>
      {!history.complete ? <p className="text-xs text-[#845A1E]">Some billing records need review. This list may be incomplete.</p> : null}
      {focus && !history.bills.some(b => b.id === focus) ? <p className="text-sm text-[#845A1E]">The linked bill could not be found in the available history.</p> : null}
      <div className="divide-y divide-[#DCE5E0]">
        {entries.map(entry => entry.kind === "bill" ? <BillRow key={`${entry.bill.id}:${version}:${refresh}:${focus === entry.bill.id}`} programId={programId} studentId={studentId} payerLabel={payerLabel} bill={entry.bill} timeZone={timeZone} focused={focus === entry.bill.id} receipt={receipts.find(r => r.stripeInvoiceId === entry.bill.id)} onRemind={() => onRemind(entry.bill.id)} /> : <div key={entry.receipt.id} className="py-3 text-sm"><div className="flex justify-between gap-3"><strong>{money(entry.receipt.amountCents, entry.receipt.currency)}</strong><span className="font-medium text-[#17624F]">{entry.receipt.refundedAmountCents >= entry.receipt.amountCents ? "Refunded" : entry.receipt.refundedAmountCents ? "Partly refunded" : "Paid"}</span></div><p className="mt-1 text-xs text-[#657178]">{stamp(entry.receipt.createdAt, timeZone)}</p><DurableReceiptLink programId={programId} paymentId={entry.receipt.id} /></div>)}
      </div>
      {!history.bills.length && !receipts.length ? <p className="py-3 text-sm text-[#657178]">No bills or payments recorded.</p> : null}
    </>}
  </section>;
}
const money = (n: number, currency: string) => new Intl.NumberFormat("en-CA", { style: "currency", currency: currency.toUpperCase() }).format(n / 100);
const stamp = (v: string, timeZone: string) => new Date(v).toLocaleString("en-CA", { timeZone, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
function BillRow({ programId, studentId, bill, timeZone, focused, receipt, onRemind, payerLabel }: { programId: string; studentId: string; bill: PaymentBill; timeZone: string; focused: boolean; receipt?: FinanceChargeRow; onRemind: () => void; payerLabel: string }) {
  const [open, setOpen] = useState(focused);
  const [detail, setDetail] = useState<PaymentBillDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void requestHistory<PaymentBillDetails>(programId, { studentProfileId: studentId, invoiceId: bill.id }, controller.signal).then(setDetail).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [open, programId, studentId, bill.id, retry]);
  useEffect(() => { if (focused) ref.current?.scrollIntoView({ block: "nearest" }); }, [focused]);
  const current = detail?.bill || bill;
  const label = paymentBillLabel(current);
  const unpaid = ["open", "uncollectible"].includes(current.status) && current.remainingCents > 0;
  const tone = unpaid ? "text-[#B42318]" : current.status === "paid" ? "text-[#17624F]" : "text-[#657178]";
  return <div ref={ref} className={`py-1 ${focused ? "border-l-2 border-l-[#17624F] pl-3" : ""}`}>
    <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)} className="press-feedback flex min-h-16 w-full items-start justify-between gap-3 rounded-md py-3 text-left focus-visible:outline-2 focus-visible:outline-[#17624F]">
      <span className="min-w-0"><span className="block text-base font-semibold">{money(current.totalCents, current.currency)}</span><span className="mt-1 block text-xs leading-5 text-[#657178]">{current.coverageVerified ? current.periods.map(p => paymentPeriod(p.start, p.end, timeZone)).join(" · ") : "Coverage dates unavailable"}</span></span>
      <span className="flex shrink-0 items-center gap-2 pt-0.5"><span className={`text-sm font-semibold ${tone}`}>{label}</span><svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={`h-4 w-4 text-[#657178] transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}><path d="m5 7.5 5 5 5-5" /></svg></span>
    </button>
    {open ? <div className="space-y-3 pb-4 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs leading-5 text-[#52616A]">
        {current.number ? <><dt>Bill</dt><dd className="text-right">{current.number}</dd></> : null}
        {current.dueAt ? <><dt>Due</dt><dd className="text-right">{stamp(current.dueAt, timeZone)}</dd></> : null}
        {current.paidAt ? <><dt>{current.paidCents > 0 ? "Paid" : "Settled"}</dt><dd className="text-right">{stamp(current.paidAt, timeZone)}</dd></> : null}
        {current.paidCents > 0 ? <><dt>Amount paid</dt><dd className="text-right">{money(current.paidCents, current.currency)}</dd></> : null}
        {current.creditedCents > 0 ? <><dt>Tuition credited</dt><dd className="text-right">{money(current.creditedCents, current.currency)}</dd></> : null}
        {unpaid ? <><dt>Remaining</dt><dd className="text-right font-semibold text-[#B42318]">{money(current.remainingCents, current.currency)}</dd></> : null}
        {current.refundedCents > 0 ? <><dt>Refunded</dt><dd className="text-right">{money(current.refundedCents, current.currency)}</dd></> : null}
      </dl>
      {error ? <p role="alert" className="text-[#845A1E]">{error} <button type="button" onClick={() => { setError(null); setRetry(v => v + 1); }} className="min-h-10 underline">Try again</button></p> : !detail ? <Loading>Checking payment attempts…</Loading> : <>
        {unpaid ? <div className="space-y-1 border-l-2 border-[#C96242] pl-3"><p className="font-medium">{detail.reason || (detail.attempts.some(a => a.status === "failed") ? "No specific failure reason provided." : "Payment has not been received.")}</p>{detail.instruction ? <p className="text-sm leading-5 text-[#52616A]">{detail.instruction.replace(/^Payer:/, `${payerLabel}:`)}</p> : null}</div> : null}
        {detail.attempts.length ? <div className="space-y-2"><h4 className="text-xs font-semibold text-[#52616A]">Payment attempts</h4>{detail.attempts.map(attempt => <div key={attempt.id} className="text-xs leading-5"><p><span className={attempt.status === "failed" ? "font-semibold text-[#B42318]" : attempt.status === "paid" ? "font-semibold text-[#17624F]" : "font-semibold"}>{attempt.status === "failed" ? "Failed" : attempt.status === "paid" ? "Succeeded" : "Processing"}</span> · {stamp(attempt.at, timeZone)}</p>{attempt.reason ? <p className="text-[#657178]">{attempt.reason}</p> : null}</div>)}</div> : null}
        {!detail.attemptsComplete ? <p className="text-xs text-[#845A1E]">Some payment attempts could not be loaded.</p> : null}
        {unpaid && !detail.attempts.length ? <p className="text-xs text-[#657178]">No dated payment attempts were returned by Stripe.</p> : null}
        {unpaid ? <p className="text-xs text-[#657178]">{current.nextRetryAt ? `Stripe retry date: ${stamp(current.nextRetryAt, timeZone)}` : "No next retry date provided by Stripe."}</p> : null}
        {current.status === "open" && unpaid && !detail.processing ? <button type="button" onClick={onRemind} className="press-feedback min-h-11 rounded-md border border-[#B6CCC1] px-3 text-sm font-semibold text-[#17624F] focus-visible:outline-2 focus-visible:outline-[#17624F]">Send payment reminder</button> : null}
      </>}
      {current.lastReminderAt ? <p className="text-xs text-[#657178]">Last reminder: {stamp(current.lastReminderAt, timeZone)}</p> : null}
      {receipt ? <DurableReceiptLink programId={programId} paymentId={receipt.id} /> : null}
    </div> : null}
  </div>;
}
