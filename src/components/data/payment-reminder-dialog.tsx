"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { loadCachedSession } from "@/lib/client-cache";
import { useHideMobileChromeWhileMounted, useModalFocusTrap } from "@/hooks/use-modal-behavior";
import type { PaymentReminder } from "@/lib/finance/payment-reminder";

export async function paymentReminderRequest<T>(programId: string, endpoint: "payment-standing" | "payment-reminders", body: object): Promise<T> {
  const session = await loadCachedSession();
  if (!session) throw new Error("Please sign in again.");
  const response = await fetch(`/api/programs/${programId}/finance/${endpoint}`, { method: "POST", headers: { authorization: `Bearer ${session.access_token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not load payment details.");
  return result;
}

export function PaymentReminderDialog({ programId, studentIds, requestIds = [], month, invoiceId, timeZone, onClose, onSent }: {
  programId: string; studentIds: string[]; requestIds?: string[]; month?: string; invoiceId?: string; timeZone: string; onClose: () => void; onSent: (message: string) => void;
}) {
  const [entries, setEntries] = useState<PaymentReminder[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<string, string>>({});
  const ref = useRef<HTMLDivElement>(null);
  const close = () => { if (!busy) onClose(); };
  useModalFocusTrap(ref, true, close);
  useHideMobileChromeWhileMounted();
  const idsKey = JSON.stringify(studentIds);
  const requestIdsKey = JSON.stringify(requestIds);
  useEffect(() => {
    let cancelled = false;
    const ids = JSON.parse(idsKey) as string[];
    async function preview() {
      const result = { entries: [] as PaymentReminder[], warnings: [] as string[] };
      for (let offset = 0; offset < ids.length; offset += 20) {
        if (cancelled) return result;
        const batch = await paymentReminderRequest<typeof result>(programId, "payment-reminders", { action: "preview", studentIds: ids.slice(offset, offset + 20), month });
        result.entries.push(...batch.entries); result.warnings.push(...batch.warnings);
      }
      const applications=JSON.parse(requestIdsKey) as string[];
      for(let offset=0;offset<applications.length;offset+=20){
        if(cancelled)return result;
        const batch=await paymentReminderRequest<typeof result>(programId,"payment-reminders",{action:"preview",studentIds:[],requestIds:applications.slice(offset,offset+20),month});
        result.entries.push(...batch.entries);result.warnings.push(...batch.warnings);
      }
      return result;
    }
    void preview().then(result => {
      const entries = invoiceId ? result.entries.filter(e => e.invoiceId === invoiceId) : result.entries;
      if (!cancelled) { setEntries(entries); setSelected(entries.filter(e => e.eligible).map(e => e.invoiceId)); setWarnings(result.warnings); }
    }).catch(error => { if (!cancelled) setError(error.message); });
    return () => { cancelled = true; };
  }, [programId, idsKey, requestIdsKey, month, invoiceId]);
  const stamp = (value: string) => new Date(value).toLocaleString("en-CA", { timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  async function send() {
    if (busy || !entries || finished) return;
    setBusy(true); setError(null);
    try {
      const result = { sent: 0, skipped: 0, failed: 0, warnings: [] as string[] };
      const chosen = entries.filter(e => selected.includes(e.invoiceId));
      for (let offset = 0; offset < chosen.length; offset += 20) {
        const batchEntries=chosen.slice(offset,offset+20);
        const batch = await paymentReminderRequest<typeof result & { outcomes: Array<{ invoiceId: string; status: string }> }>(programId, "payment-reminders", { action: "send", studentIds: [...new Set(batchEntries.filter(e=>e.kind!=="enrollment").map(e=>e.studentId))],requestIds:batchEntries.filter(e=>e.kind==="enrollment").map(e=>e.requestId), month, confirmed: batchEntries.map(e => ({ invoiceId: e.invoiceId, fingerprint: e.fingerprint })) });
        setOutcomes(current => ({ ...current, ...Object.fromEntries(batch.outcomes.map(o => [o.invoiceId, o.status])) }));
        result.sent += batch.sent; result.skipped += batch.skipped; result.failed += batch.failed; result.warnings.push(...batch.warnings);
      }
      const message = `${result.sent} reminder${result.sent === 1 ? "" : "s"} sent${result.skipped ? ` · ${result.skipped} skipped (paid, unavailable, or recently reminded)` : ""}${result.failed ? ` · ${result.failed} not confirmed sent—check delivery before retrying` : ""}.`;
      setFinished(true); setWarnings(result.warnings); onSent(message); setError(message);
    } catch (error) { const message = `${error instanceof Error ? error.message : "Could not send reminders."} Check delivery history before retrying; earlier batches may have been sent.`; setError(message); onSent(message); setFinished(true); }
    finally { setBusy(false); }
  }
  return createPortal(<div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-black/35 p-4" onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="reminder-title" className="flex max-h-[85dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white text-[#26323A] outline-none">
      <div className="border-b border-[#E3E8E6] px-5 py-4"><h2 id="reminder-title" className="text-lg font-semibold">{invoiceId ? "Send payment reminder" : "Send payment reminders"}</h2><p className="mt-1 text-sm text-[#657178]">{invoiceId ? "Review the email. Includes a direct payment link. One reminder per bill every 24 hours." : "Review before sending. Separate emails for unpaid invoices and incomplete enrollment. One reminder per invoice or application every 24 hours."}</p></div>
      <div className="min-h-0 overflow-y-auto px-5 py-2">
        {!entries && !error ? <p role="status" className="py-8 text-center">Checking payments and enrollment…</p> : null}
        {entries?.map((entry, index) => <div key={entry.invoiceId} className="border-b border-[#E3E8E6] py-4 last:border-0">
          <label className="flex items-start gap-3"><input type="checkbox" className="mt-1 h-4 w-4 accent-[#17624F]" checked={selected.includes(entry.invoiceId)} disabled={!entry.eligible || busy || finished} onChange={event => setSelected(current => event.target.checked ? [...current, entry.invoiceId] : current.filter(id => id !== entry.invoiceId))} /><span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{entry.studentName} · {entry.kind==="enrollment"?"Awaiting enrollment":new Intl.NumberFormat("en-CA", { style: "currency", currency: entry.currency.toUpperCase() }).format(entry.amountCents / 100)+" unpaid"}</span><span className="mt-1 block break-words text-sm text-[#52616A]">{entry.recipientName} — {entry.email || "No email"}</span></span></label>
          {entry.unavailableReason ? <p className="mt-2 text-xs text-[#845A1E]">{entry.unavailableReason}</p> : null}
          {entry.sentAt ? <p className="mt-1 text-xs text-[#657178]">Last sent {stamp(entry.sentAt)}</p> : null}
          {entry.nextEligibleAt ? <p className="mt-1 text-xs text-[#657178]">Available {stamp(entry.nextEligibleAt)}</p> : null}
          {outcomes[entry.invoiceId] ? <p className="mt-2 text-sm font-medium" role="status">{outcomes[entry.invoiceId].startsWith("sent") ? "Reminder sent. Another reminder is available after 24 hours." : outcomes[entry.invoiceId] === "failed" ? "Delivery not confirmed. Check delivery history before retrying." : "Skipped. The invoice or reminder availability changed."}</p> : null}
          <details open={index === 0} className="mt-3"><summary className="cursor-pointer text-sm font-medium underline underline-offset-2">Email preview</summary><p className="mt-3 text-sm font-semibold">{entry.subject}</p><p className="mt-2 whitespace-pre-line text-sm leading-6 text-[#52616A]">{entry.message}</p><span className="mt-3 inline-block rounded-lg bg-[#17624F] px-4 py-2 text-sm font-semibold text-white">{entry.kind==="enrollment"?"Complete enrollment":"Resolve payment"}</span><p className="mt-2 text-xs text-[#657178]">{entry.kind==="enrollment"?"Opens this approved application. Sign in with the account used to apply if asked.":"Opens this existing invoice on Stripe’s secure payment page."}</p></details>
        </div>)}
        {entries && !entries.length ? <p className="py-6 text-sm">No unpaid invoices or incomplete enrollments to remind.</p> : null}
        {warnings.map((warning, index) => <p key={index} role="status" className="py-2 text-sm text-[#845A1E]">{warning}</p>)}
        {error ? <p role="status" className="py-3 text-sm text-[#845A1E]">{error}</p> : null}
      </div>
      <div className="flex justify-end gap-3 border-t border-[#E3E8E6] px-5 py-4"><button type="button" disabled={busy} onClick={close} className="press-feedback min-h-11 rounded-lg px-4 text-sm font-semibold focus-visible:outline-2">{finished ? "Done" : "Cancel"}</button>{!finished ? <button type="button" disabled={busy || !entries || !selected.length} onClick={() => void send()} className="press-feedback min-h-11 rounded-lg bg-[#17624F] px-4 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F] disabled:opacity-40">{busy ? "Sending…" : `Send (${selected.length})`}</button> : null}</div>
    </div>
  </div>, document.body);
}
