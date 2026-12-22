"use client";

import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useModalFocusTrap } from "@/hooks/use-modal-behavior";
import { getCurrentAccessToken, invalidateProgramCaches } from "@/components/data/program-builder-shared";
import { assignmentPermissions, instructorPermissionFields } from "@/lib/programs/instructor-assignment";

type ClassOption = { id: string; title: string };

export function AssignClassInstructorDialog({ slug, teacherId, teacherName, programs, onClose, onAssigned }: {
  slug: string;
  teacherId: string;
  teacherName: string;
  programs: ClassOption[];
  onClose: () => void;
  onAssigned: (message: string) => void;
}) {
  const [programId, setProgramId] = useState("");
  const [permissions, setPermissions] = useState(() => assignmentPermissions(true));
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const modal = useRef<HTMLDivElement>(null);
  useModalFocusTrap(modal, true, busy ? undefined : onClose);
  const program = programs.find(item => item.id === programId);
  const allEnabled = instructorPermissionFields.every(([key]) => permissions[key]);

  async function assign() {
    if (!program || busy) return;
    setBusy(true);
    setError(null);
    try {
      const token = await getCurrentAccessToken();
      if (!token) throw new Error("Sign in again to assign an instructor.");
      const response = await fetch(`/api/programs/${program.id}/instructors`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ teacherId, permissions, confirmed: true }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not assign instructor.");
      invalidateProgramCaches(slug, program.id);
      onAssigned(result.warning || `${teacherName} assigned to ${program.title}.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not assign instructor.");
    } finally {
      setBusy(false);
    }
  }

  const control = "press-feedback min-h-11 rounded-md px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50";
  return createPortal(
    <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-[#26323A]/35 p-4">
      <div ref={modal} role="dialog" aria-modal="true" aria-labelledby="assign-instructor-title" tabIndex={-1} className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-xl bg-white p-5 text-[#26323A] outline-none">
        <h2 id="assign-instructor-title" className="text-xl font-semibold">{review ? "Confirm assignment" : "Assign to class"}</h2>
        <p className="mt-1 break-words text-sm text-[#52616A]">{teacherName}</p>
        {review ? <div className="mt-4 space-y-3">
          <p className="font-semibold">Instructor · {program?.title}</p>
          <ul className="list-disc space-y-1 pl-5 text-sm">{instructorPermissionFields.filter(([key]) => permissions[key]).map(([key, label]) => <li key={key}>{label}</li>)}</ul>
          {!instructorPermissionFields.some(([key]) => permissions[key]) ? <p className="text-sm">Class access only.</p> : null}
          <p className="text-sm text-[#52616A]">Access starts immediately. The teacher will be notified.</p>
        </div> : <div className="mt-4 space-y-4">
          <label className="block text-sm font-semibold">Class
            <select value={programId} onChange={event => setProgramId(event.target.value)} className="mt-1 min-h-11 w-full rounded-md border border-[#CAD4D8] bg-white px-3 text-sm focus-visible:outline-2 focus-visible:outline-[#17624F]">
              <option value="">Choose a class</option>
              {programs.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </label>
          {!programs.length ? <p className="text-sm text-[#52616A]">No available classes. This teacher may already be assigned.</p> : null}
          <label className="flex min-h-11 items-center gap-3 border-b border-[#D6DCE0] pb-2 text-sm font-semibold">
            <input type="checkbox" checked={allEnabled} onChange={event => setPermissions(assignmentPermissions(event.target.checked))} className="size-5 accent-[#17624F]" /> Full instructor access
          </label>
          <fieldset><legend className="sr-only">Instructor permissions</legend>
            {instructorPermissionFields.map(([key, label]) => <label key={key} className="flex min-h-10 items-center gap-3 text-sm">
              <input type="checkbox" checked={permissions[key]} onChange={event => setPermissions(current => ({
                ...current, [key]: event.target.checked,
                ...(key === "can_decide_applications" && event.target.checked ? { can_view_applications: true } : {}),
                ...(key === "can_view_applications" && !event.target.checked ? { can_decide_applications: false } : {}),
              }))} className="size-5 accent-[#17624F]" /> {label}
            </label>)}
          </fieldset>
          <p className="text-xs text-[#657178]">For this class only. Director and staff-management permissions stay unchanged.</p>
        </div>}
        {error ? <p role="alert" className="mt-3 text-sm text-[#B42318]">{error}</p> : null}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={review ? () => { setReview(false); setError(null); } : onClose} className={control}>{review ? "Back" : "Cancel"}</button>
          <button type="button" disabled={busy || !program} onClick={review ? () => void assign() : () => setReview(true)} className={`${control} bg-[#17624F] text-white`}>{busy ? "Assigning…" : review ? "Assign instructor" : "Review"}</button>
        </div>
      </div>
    </div>, document.body,
  );
}
