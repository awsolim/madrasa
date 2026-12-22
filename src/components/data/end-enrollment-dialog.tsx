"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { loadCachedSession } from "@/lib/client-cache";
import { useHideMobileChromeWhileMounted, useModalFocusTrap } from "@/hooks/use-modal-behavior";
import { invalidatePrivateSnapshots, invalidateQueryPrefix } from "@/lib/query-cache";

type Preview = { previewKey: string; balanceCents: number | null; stopsBilling: boolean; ended?: boolean };
async function call(programId: string, studentId: string, body: object) {
  const session = await loadCachedSession();
  if (!session) throw new Error("Please sign in again.");
  const response = await fetch(`/api/programs/${programId}/students/${studentId}/remove`, { method: "POST", headers: { authorization: `Bearer ${session.access_token}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(55000) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not end enrollment.");
  return result as Preview;
}
export function EndEnrollmentDialog({ programId, studentId, studentName, onClose, onEnded }: {
  programId: string; studentId: string; studentName: string; onClose: () => void; onEnded: () => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => { if (!busy) onClose(); };
  useModalFocusTrap(ref, true, close);
  useHideMobileChromeWhileMounted();
  function finish() {
    for (const prefix of ["students:","finances:","applicant-applications:","student-inbox:"]) invalidatePrivateSnapshots(prefix);
    invalidateQueryPrefix(`billing-month:${programId}:`);
    window.dispatchEvent(new Event("tareeqah:notifications-changed"));
    onEnded();
  }
  useEffect(() => {
    let cancelled = false;
    const task = window.setTimeout(() => {
      setLoading(true); setError(null); setPreview(null);
      void call(programId, studentId, { action: "preview" }).then(result => { if (!cancelled) setPreview(result); }).catch(error=>{if(!cancelled)setError(error.message);}).finally(()=>{if(!cancelled)setLoading(false);});
    },0);
    return () => { cancelled = true; window.clearTimeout(task); };
  }, [programId,studentId,version]);
  async function confirm() {
    if (!preview || busy) return;
    if (preview.ended) { finish(); return; }
    setBusy(true); setError(null);
    try { await call(programId, studentId, { action: "confirm", confirmed: true, previewKey: preview.previewKey }); finish(); }
    catch(error){setError((error as Error).message);setPreview(null);}
    finally{setBusy(false);}
  }
  return createPortal(<div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-[#26323A]/40 px-5"><div ref={ref} role="dialog" aria-modal="true" aria-labelledby="end-enrollment-title" tabIndex={-1} className="w-full max-w-sm rounded-xl bg-white p-5 text-[#26323A] outline-none">
    <h2 id="end-enrollment-title" className="text-lg font-semibold">End enrollment?</h2>
    <p className="mt-2 text-sm text-[#52616A]">{studentName} will leave the class. Future subscription billing will stop. History is preserved.</p>
    {preview && !preview.ended ? <p className="mt-2 text-xs text-[#657178]">Unaccepted schedule requests and unused future waivers will be cancelled.</p> : null}
    {loading ? <p role="status" className="mt-4 flex items-center gap-2 text-sm"><span className="h-4 w-4 animate-spin rounded-full border-2 border-[#CBD5CF] border-t-[#17624F]" />Checking billing…</p> : preview?.ended ? <p className="mt-4 text-sm">Enrollment has already ended.</p> : preview ? <p className="mt-4 text-sm font-medium text-[#815B13]">{preview.balanceCents ? `$${(preview.balanceCents/100).toFixed(2)} overdue remains payable.` : "Existing unpaid balances, if any, remain payable."}</p> : null}
    {error ? <p role="alert" className="mt-4 text-sm text-[#B42318]">{error}</p> : null}
    {error ? <button type="button" disabled={loading} onClick={()=>setVersion(v=>v+1)} className="press-feedback mt-2 min-h-10 text-sm font-medium text-[#17624F] underline">Recheck enrollment</button> : null}
    <div className="mt-5 flex justify-end gap-2"><button type="button" disabled={busy} onClick={close} className="press-feedback min-h-11 rounded-md px-3 text-sm font-semibold">Cancel</button><button type="button" disabled={busy||loading||!preview} onClick={()=>void confirm()} className="press-feedback min-h-11 rounded-md bg-[#B42318] px-4 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40">{busy ? "Ending…" : preview?.ended ? "Done" : "End enrollment"}</button></div>
  </div></div>,document.body);
}
