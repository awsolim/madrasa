"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { loadCachedSession } from "@/lib/client-cache";
import { useHideMobileChromeWhileMounted, useModalFocusTrap } from "@/hooks/use-modal-behavior";
import { invalidatePrivateSnapshots, invalidateQueryPrefix } from "@/lib/query-cache";
import { paymentPeriod } from "@/lib/finance/payment-reminder";
import { MonthTuitionDialog } from "@/components/data/month-tuition-dialog";
type Preview = { fingerprint: string; studentName: string; month: string; timeZone: string; monthlyCents: number; isPaid: boolean; supportedMonthly: boolean;
  tracks: Array<{id:string;name:string}>; balanceCents: number;
  coverage: Array<{id:string;status:string;paidCents:number;refundedCents:number;start:string;end:string}> };
const cents = (v: string) => /^\d+(\.\d{1,2})?$/.test(v) ? Math.round(Number(v) * 100) : NaN;
const money = (v: number) => new Intl.NumberFormat("en-CA",{style:"currency",currency:"CAD"}).format(v/100);
export function InviteBackDialog({ programId, studentId, onClose, onSent }: {programId:string;studentId:string;onClose:()=>void;onSent:(message:string)=>void}) {
  const [preview,setPreview]=useState<Preview|null>(null),[error,setError]=useState<string|null>(null),[busy,setBusy]=useState(false);
  const [monthly,setMonthly]=useState(""),[first,setFirst]=useState(""),[waived,setWaived]=useState(false),[tracks,setTracks]=useState<string[]>([]),[reviewed,setReviewed]=useState(false),[confirming,setConfirming]=useState(false);
  const [sent,setSent]=useState<{registrationUrl:string;notificationWarning:string|null}|null>(null);
  const [attempted,setAttempted]=useState(false);
  const [pendingMonth,setPendingMonth]=useState<string|null>(null),[adjusting,setAdjusting]=useState(false),[version,setVersion]=useState(0);
  const operation=useRef<string|null>(null),ref=useRef<HTMLDivElement>(null);
  const close=()=>{if(!busy)onClose();};
  useModalFocusTrap(ref,!adjusting,close);useHideMobileChromeWhileMounted();
  async function call<T>(body:object):Promise<T>{const session=await loadCachedSession();if(!session)throw Error("Please sign in again.");const response=await fetch(`/api/programs/${programId}/students/${studentId}/invite-back`,{method:"POST",headers:{authorization:`Bearer ${session.access_token}`,"content-type":"application/json"},body:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw Object.assign(Error(data.error||"Could not prepare the invitation."),{pendingMonth:data.code==="pending_tuition_change"?data.month:null});return data;}
  useEffect(()=>{let active=true;void call<Preview>({action:"preview"}).then(p=>{if(!active)return;setPreview(p);setMonthly((p.monthlyCents/100).toFixed(2));setFirst(p.coverage.length?"0":(p.monthlyCents/100).toFixed(2));setTracks(p.tracks.length===1?[p.tracks[0].id]:[]);}).catch(e=>{if(active){setError(e.message);setPendingMonth(e.pendingMonth||null);}});return()=>{active=false;};
    // A dialog is scoped to one student and remounted for each invitation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[programId,studentId,version]);
  const monthlyCents=cents(monthly),firstCents=cents(first);
  const valid=preview&&(!preview.tracks.length||tracks.length>0)&&(!preview.coverage.length||reviewed)&&(!preview.isPaid||waived||(preview.supportedMonthly&&Number.isSafeInteger(monthlyCents)&&monthlyCents>=50&&monthlyCents<=1_000_000&&Number.isSafeInteger(firstCents)&&firstCents>=0&&firstCents<=1_000_000&&(firstCents===0||firstCents>=50)&&(!preview.coverage.length||firstCents===0)));
  async function send(){if(!preview||!valid||busy)return;setBusy(true);setAttempted(true);setError(null);operation.current??=crypto.randomUUID();try{const result=await call<{registrationUrl:string;notificationWarning:string|null}>({action:"confirm",confirmed:true,operationId:operation.current,fingerprint:preview.fingerprint,monthlyCents,firstMonthCents:firstCents,waived,trackIds:tracks,coverageReviewed:reviewed});setSent(result);for(const prefix of ["teacher-roster:","teacher-inbox:","student-inbox:","applications:","finances:","students:","student-activity:"]) {invalidatePrivateSnapshots(prefix);invalidateQueryPrefix(prefix);}onSent(result.notificationWarning||"Return invitation sent. Waiting for family confirmation.");}catch(e){setError(e instanceof Error?e.message:"Could not send the invitation.");}finally{setBusy(false);}}
  const month=preview?new Date(`${preview.month}-15T12:00:00Z`).toLocaleDateString("en-CA",{timeZone:"UTC",month:"long",year:"numeric"}):"";
  if(adjusting) return <MonthTuitionDialog programId={programId} studentId={studentId} studentName={preview?.studentName||"Student"} timeZone={preview?.timeZone||"UTC"} onClose={()=>{setAdjusting(false);setError(null);setPendingMonth(null);setVersion(v=>v+1);}} onSaved={()=>{setPreview(null);}} />;
  return createPortal(<div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-black/35 p-4"><div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="invite-back-title" className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-xl bg-white text-[#26323A] outline-none">
    <div className="border-b border-[#E2E8E4] px-5 py-4"><h2 id="invite-back-title" className="text-lg font-semibold">Invite back{preview?` · ${preview.studentName}`:""}</h2></div>
    <div className="space-y-4 overflow-y-auto px-5 py-4">
      {!preview&&!error?<p role="status" className="flex items-center gap-2 text-sm"><span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-[#D3DED8] border-t-[#17624F]"/>Checking previous enrollment…</p>:null}
      {sent?<><p className="font-medium text-[#17624F]">{sent.notificationWarning||"Invitation sent. Enrollment remains inactive until confirmed."}</p><button type="button" onClick={()=>void navigator.clipboard.writeText(sent.registrationUrl).then(()=>setError("Registration link copied.")).catch(()=>setError("Could not copy the link."))} className="press-feedback min-h-11 rounded-md border border-[#BACDC2] px-3 text-sm font-semibold text-[#17624F]">Copy registration link</button></>:preview?<>
        <p className="text-sm text-[#657178]">{confirming?"Review the terms before sending.":"The student or parent must confirm to rejoin."}</p>
        {preview.tracks.length?<fieldset disabled={busy||confirming} className="space-y-2"><legend className="mb-2 text-sm font-semibold">Section</legend>{preview.tracks.map(t=><label key={t.id} className="flex min-h-10 items-center gap-3 text-sm"><input type="checkbox" checked={tracks.includes(t.id)} onChange={e=>setTracks(v=>e.target.checked?[...v,t.id]:v.filter(id=>id!==t.id))} className="h-4 w-4 accent-[#17624F]"/>{t.name}</label>)}</fieldset>:null}
        <p className="text-sm"><span className="text-[#657178]">Return month</span><strong className="ml-3">{month}</strong></p>
        {preview.isPaid?<>
          <label className="flex min-h-10 items-center gap-3 text-sm"><input type="checkbox" checked={waived} disabled={busy||confirming} onChange={e=>setWaived(e.target.checked)} className="h-4 w-4 accent-[#17624F]"/>Waive future tuition</label>
          {!waived?<>{!preview.supportedMonthly?<p className="text-sm text-[#845A1E]">This pricing plan needs individual review. Return invitations support calendar-month tuition or a waived place.</p>:<div className="grid grid-cols-2 gap-3"><label className="text-sm">Monthly tuition ($)<input disabled={busy||confirming} value={monthly} onChange={e=>setMonthly(e.target.value)} inputMode="decimal" className="mt-1 h-11 w-full rounded-md border border-[#BCC9C2] px-3"/></label><label className="text-sm">{month} ($)<input disabled={busy||confirming||preview.coverage.length>0} value={first} onChange={e=>setFirst(e.target.value)} inputMode="decimal" className="mt-1 h-11 w-full rounded-md border border-[#BCC9C2] px-3 disabled:bg-[#F3F6F4]"/></label></div>}</>:<p className="text-sm">No payment or subscription will be started.</p>}
          {!waived&&preview.supportedMonthly?<p className="text-xs leading-5 text-[#657178]">The return-month amount stays due if registration is delayed. Later months use {Number.isSafeInteger(monthlyCents)?money(monthlyCents):"the monthly price"}.</p>:null}
        </>:<p className="text-sm text-[#17624F]">Free enrollment · confirmation required.</p>}
        {preview.balanceCents>0?<p className="border-l-2 border-[#BE6F37] pl-3 text-sm text-[#845A1E]">{money(preview.balanceCents)} in earlier unpaid bills remains separate.</p>:null}
        {preview.coverage.length?<section className="space-y-2 border-l-2 border-[#BE6F37] pl-3"><h3 className="text-sm font-semibold">Previous coverage overlaps {month}</h3>{preview.coverage.map(c=><p key={c.id} className="text-xs leading-5">{paymentPeriod(c.start,c.end,preview.timeZone)} · {money(c.paidCents-c.refundedCents)} received{c.status!=="paid"?" · unpaid balance may remain":""}</p>)}<p className="text-xs leading-5">No second bill for this month. Review or adjust the existing bill in Finances.</p><label className="flex items-start gap-2 text-sm"><input type="checkbox" disabled={busy||confirming} checked={reviewed} onChange={e=>setReviewed(e.target.checked)} className="mt-1 h-4 w-4 accent-[#17624F]"/>I reviewed the existing coverage.</label></section>:null}
      </>:null}
      {error?<p role="status" className="text-sm text-[#9A4F25]">{error}</p>:null}
      {pendingMonth?<button type="button" onClick={()=>setAdjusting(true)} className="press-feedback min-h-11 rounded-md border border-[#BACDC2] px-3 text-sm font-semibold text-[#17624F]">Review unfinished tuition change</button>:null}
    </div>
    <div className="flex justify-end gap-2 border-t border-[#E2E8E4] px-5 py-3"><button type="button" onClick={sent||attempted?close:confirming?()=>setConfirming(false):close} disabled={busy} className="press-feedback min-h-11 rounded-md px-3 text-sm font-semibold">{sent?"Done":attempted?"Close":confirming?"Back":"Cancel"}</button>{!sent&&preview?<button type="button" disabled={!valid||busy} onClick={()=>confirming?void send():setConfirming(true)} className="press-feedback min-h-11 rounded-md bg-[#17624F] px-4 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F] disabled:opacity-40">{busy?"Sending…":confirming?"Send invitation":"Review"}</button>:null}</div>
  </div></div>,document.body);
}
