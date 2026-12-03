"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useHideMobileChromeWhileMounted, useModalFocusTrap } from "@/hooks/use-modal-behavior";
import { loadCachedSession } from "@/lib/client-cache";
import { invalidatePrivateSnapshots, invalidateQueryPrefix } from "@/lib/query-cache";
import type { CycleAdjustmentChoice, CycleAdjustmentKind, CycleAdjustmentRecord } from "@/lib/finance/cycle-adjustment";

type Preview = { choices: CycleAdjustmentChoice[]; previous: CycleAdjustmentRecord[]; warnings: string[] };
async function call(programId: string, body: object) {
  const session = await loadCachedSession();
  if (!session) throw new Error("Please sign in again.");
  const response = await fetch(`/api/programs/${programId}/finance/cycle-adjustments`, { method: "POST", headers: { authorization: `Bearer ${session.access_token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not check this payment.");
  return result;
}
export function CycleAdjustmentDialog({ programId, studentId, studentName, requestId, timeZone, onClose, onSaved }: {
  programId: string; studentId: string; studentName: string; requestId?: string; timeZone: string; onClose: () => void; onSaved: () => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState("");
  const [kind, setKind] = useState<CycleAdjustmentKind>("waiver");
  const [reason, setReason] = useState("");
  const [receivedOn, setReceivedOn] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => { if (!busy) onClose(); };
  useModalFocusTrap(ref, true, close);
  useHideMobileChromeWhileMounted();
  useEffect(() => {
    let active = true;
    call(programId, { action: "preview", studentProfileId: studentId, requestId }).then((result: Preview) => {
      if (active) { setPreview(result); setSelected(result.choices[0]?.key ?? ""); }
    }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [programId, studentId, requestId]);
  const choice = preview?.choices.find(c => c.key === selected);
  const money = (amount: number, currency: string) => new Intl.NumberFormat("en-CA", { style: "currency", currency: currency.toUpperCase() }).format(amount / 100);
  const month = (value: string) => new Date(`${value}-15T12:00:00Z`).toLocaleDateString("en-CA", { timeZone, month: "long", year: "numeric" });
  async function save(operationId?: string) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      await call(programId, { action: "confirm", confirmed: true, studentProfileId: studentId, requestId, operationId, key: choice?.key, fingerprint: choice?.fingerprint, kind, reason, receivedOn });
      invalidateQueryPrefix(`billing-month:${programId}:`);
      invalidatePrivateSnapshots(`student-activity:`);
      invalidatePrivateSnapshots(`payment-history:${programId}:`);
      setSaved(true); onSaved();
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }
  return createPortal(<div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-[#26323A]/40 p-4"><div ref={ref} role="dialog" aria-modal="true" aria-labelledby="cycle-adjustment-title" tabIndex={-1} className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-xl bg-white p-5 text-[#26323A] outline-none">
    <h2 id="cycle-adjustment-title" className="text-lg font-semibold">Adjust one payment</h2><p className="mt-1 text-sm text-[#52616A]">{studentName}</p>
    {saved ? <p role="status" className="my-6 font-medium text-[#17624F]">Change saved. Normal payments continue after this exception.{choice?.target === "opening" ? " The family must still complete enrollment." : ""}</p> : <>
      {!preview && !error ? <p role="status" className="flex items-center gap-2 py-6"><span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-[#CDD7D2] border-t-[#17624F]" />Checking payments…</p> : null}
      {preview && !confirming ? <div className="mt-5 space-y-4">
        {preview.choices.length ? <>
          <label className="block text-sm font-medium">Payment<select value={selected} onChange={event => { setSelected(event.target.value); setKind("waiver"); }} className="mt-1 min-h-11 w-full rounded-md border border-[#CDD7D2] bg-white px-3">{preview.choices.map(c => <option key={c.key} value={c.key}>{month(c.month)} — {c.target === "opening" ? "opening month" : c.target === "next" ? "next payment" : "unpaid bill"}{c.target !== "opening" ? ` · ${money(c.amountCents,c.currency)}` : ""}</option>)}</select></label>
          <label className="block text-sm font-medium">Change<select value={kind} onChange={event => setKind(event.target.value as CycleAdjustmentKind)} className="mt-1 min-h-11 w-full rounded-md border border-[#CDD7D2] bg-white px-3"><option value="waiver">Waive this payment</option>{choice?.target === "invoice" ? <option value="external">Record e-transfer / external payment</option> : null}</select></label>
          {kind === "external" ? <label className="block text-sm font-medium">Payment received on<input type="date" value={receivedOn} onChange={e => setReceivedOn(e.target.value)} className="mt-1 min-h-11 w-full rounded-md border border-[#CDD7D2] px-3" /><span className="mt-1 block text-xs text-[#52616A]">Confirm the masjid received the full outstanding amount.</span></label> : null}
          <label className="block text-sm font-medium">Reason / reference<textarea value={reason} maxLength={500} onChange={event => setReason(event.target.value)} className="mt-1 min-h-20 w-full rounded-md border border-[#CDD7D2] p-3" /></label>
        </> : <p className="text-sm">No eligible payment to adjust.</p>}
        {preview.previous.map(record => <div key={record.id} className="border-t border-[#E3E8E6] pt-3 text-sm"><p className="font-medium">{month(record.month)} · {record.kind === "external" ? "External payment" : "Waiver"} · {record.status === "processing" ? "Confirmation pending" : record.status}</p><p className="mt-1 text-[#52616A]">{record.reason}</p>{record.status === "processing" ? <button type="button" disabled={busy} onClick={() => void save(record.id)} className="press-feedback mt-2 min-h-11 rounded-md border border-[#CDD7D2] px-3 font-medium">Recheck pending change</button> : null}</div>)}
        {preview.warnings.map((warning,i) => <p key={i} className="text-sm text-[#845A1E]">{warning}</p>)}
      </div> : null}
      {confirming && choice ? <div className="my-5 space-y-3 text-sm"><p className="text-base font-semibold">{month(choice.month)}</p><p>{choice.target === "opening" ? `No opening-month charge. Normal monthly tuition: ${money(choice.amountCents,choice.currency)}.` : `${kind === "external" ? "Record received payment of" : "Waive"} ${money(choice.amountCents,choice.currency)}.`}</p><p>Reason: {reason}</p><p className="text-[#52616A]">{choice.target === "opening" ? "The family must complete Checkout and save a payment method. Regular payments begin on the next first of the month." : "This applies to this payment only. Future payments continue normally."}</p></div> : null}
    </>}
    {error ? <p role="alert" className="mt-4 text-sm text-[#B42318]">{error}</p> : null}
    <div className="mt-6 flex justify-end gap-3">{confirming && !saved ? <button type="button" disabled={busy} onClick={() => setConfirming(false)} className="press-feedback min-h-11 rounded-md px-3 text-sm font-semibold focus-visible:outline-2">Back</button> : null}<button type="button" disabled={busy} onClick={close} className="press-feedback min-h-11 rounded-md px-4 text-sm font-semibold focus-visible:outline-2">{saved ? "Done" : "Close"}</button>{!saved && choice ? <button type="button" disabled={busy || reason.trim().length < 3 || (kind === "external" && !receivedOn)} onClick={() => confirming ? void save() : setConfirming(true)} className="press-feedback min-h-11 rounded-md bg-[#17624F] px-4 text-sm font-semibold text-white focus-visible:outline-2 disabled:opacity-40">{busy ? "Saving…" : confirming ? "Confirm change" : "Review change"}</button> : null}</div>
  </div></div>, document.body);
}
