"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { loadCachedSession } from "@/lib/client-cache";
import {
  useHideMobileChromeWhileMounted,
  useModalFocusTrap,
} from "@/hooks/use-modal-behavior";
import {
  invalidatePrivateSnapshots,
  invalidateQueryPrefix,
} from "@/lib/query-cache";
import { ScheduleChangeDialog } from "./schedule-change";
import Link from "next/link";

type Student = {
  id: string;
  name: string;
  tracks: string[];
  alreadyInSection: boolean;
  amountCents: number | null;
  change: {
    id: string;
    status: string;
    accepted: boolean;
    effectiveAt: string;
    attendanceAppliedAt?: string | null;
    acceptBefore?: string;
  } | null;
};
type Snapshot = {
  ready: boolean;
  program: {
    title: string;
    isPaid: boolean;
    timeZone: string;
    trackId: string | null;
    month: string | null;
    priceCents: number;
  };
  tracks: { id: string; name: string }[];
  students: Student[];
  applications: {
    id: string;
    name: string;
    status: string;
    trackId: string | null;
  }[];
};
const button =
  "press-feedback min-h-11 rounded-md px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F] disabled:opacity-40";
const money = (c: number) =>
  new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(
    c / 100,
  );
export function SectionTransitionDialog({
  programId,
  onClose,
  onUpdated,
  applicationsHref,
}: {
  programId: string;
  onClose: () => void;
  onUpdated: () => void;
  applicationsHref?: string;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const [track, setTrack] = useState(""),
    [month, setMonth] = useState(""),
    [price, setPrice] = useState(""),
    [review, setReview] = useState(false);
  const [student, setStudent] = useState<Student | null>(null),
    [search, setSearch] = useState(""),
    [filter, setFilter] = useState("all");
  const [openedAt] = useState(Date.now);
  const ref = useRef<HTMLDivElement>(null);
  useModalFocusTrap(ref, !student, () => {
    if (!busy) onClose();
  });
  useHideMobileChromeWhileMounted();
  const call = useCallback(
    async (body?: object) => {
      const session = await loadCachedSession();
      if (!session) throw Error("Please sign in again.");
      const response = await fetch(
        `/api/programs/${programId}/section-transition`,
        {
          method: body ? "POST" : "GET",
          cache: "no-store",
          headers: {
            authorization: `Bearer ${session.access_token}`,
            "content-type": "application/json",
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(30000),
        },
      );
      const data = await response.json();
      if (!response.ok)
        throw Error(data.error || "Could not load the transition.");
      return data;
    },
    [programId],
  );
  const load = useCallback(
    async (seed = false) => {
      const data: Snapshot = await call();
      setSnapshot(data);
      if (seed) {
        setTrack(data.program.trackId || "");
        setMonth(data.program.month || "");
        setPrice((data.program.priceCents / 100).toFixed(2));
      }
    },
    [call],
  );
  useEffect(() => {
    let active = true;
    void call()
      .then((data: Snapshot) => {
        if (active) {
          setSnapshot(data);
          setTrack(data.program.trackId || "");
          setMonth(data.program.month || "");
          setPrice((data.program.priceCents / 100).toFixed(2));
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [call]);
  const cents = /^\d+(\.\d{1,2})?$/.test(price)
    ? Math.round(Number(price) * 100)
    : NaN;
  const outdated =
    snapshot?.applications.filter(
      (a) => a.trackId !== (snapshot.program.trackId || track),
    ) || [];
  async function configure() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await call({
        action: "configure",
        confirmed: true,
        trackId: track,
        month,
        priceCents: cents,
      });
      setReview(false);
      await load(true);
      invalidateQueryPrefix("program-detail:");
      invalidateQueryPrefix("program-apply:");
      invalidatePrivateSnapshots("");
      onUpdated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save setup.");
    } finally {
      setBusy(false);
    }
  }
  function status(s: Student) {
    if (s.change && ["review", "cancelling"].includes(s.change.status))
      return "Review needed";
    if (s.change?.status === "processing") return "Saving change";
    if (s.alreadyInSection && !s.change?.accepted) return "Already attending";
    if (!s.change || s.change.status === "cancelled") return "Not sent";
    if (s.change.status === "awaiting_acceptance")
      return Date.parse(s.change.acceptBefore || s.change.effectiveAt) <=
        openedAt
        ? "Date passed · follow up"
        : "Awaiting response";
    if (s.change.status === "declined") return "Declined";
    if (s.change.status === "processing") return "Saving change";
    if (s.change.accepted)
      return s.change.status === "applied" ? "Moved" : "Accepted";
    return "Review needed";
  }
  const visible =
    snapshot?.students.filter(
      (s) =>
        s.name.toLowerCase().includes(search.toLowerCase()) &&
        (filter === "all" ||
          (filter === "attention"
            ? Boolean(
                s.change &&
                  ["processing", "review", "cancelling"].includes(
                    s.change.status,
                  ),
              ) ||
              (!s.alreadyInSection && !s.change?.accepted)
            : status(s) === filter)),
    ) || [];
  if (student)
    return (
      <ScheduleChangeDialog
        programId={programId}
        studentId={student.id}
        requestId={
          student.change &&
          !["cancelled", "declined", "applied"].includes(student.change.status)
            ? student.change.id
            : undefined
        }
        initialTrackIds={
          snapshot?.program.trackId ? [snapshot.program.trackId] : undefined
        }
        onClose={() => {
          setStudent(null);
          void load().catch((e) => setError(e.message));
        }}
        onSaved={() => {
          void load().catch((e) => setError(e.message));
          onUpdated();
        }}
      />
    );
  return createPortal(
    <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-black/35 p-4">
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="section-transition-title"
        className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-xl bg-white text-[#26323A] outline-none"
      >
        <header className="flex items-center justify-between gap-3 border-b border-[#DDE5E0] p-5">
          <h2 id="section-transition-title" className="text-lg font-semibold">
            Schedule transition
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className={button}
          >
            Close
          </button>
        </header>
        <div className="space-y-4 overflow-y-auto p-5">
          {!snapshot && !error ? (
            <p role="status" className="flex items-center gap-2">
              <span
                aria-hidden
                className="h-4 w-4 animate-spin rounded-full border-2 border-[#CDD7D2] border-t-[#17624F]"
              />
              Loading students…
            </p>
          ) : null}
          {snapshot ? (
            <>
              <p className="text-sm font-medium">{snapshot.program.title}</p>
              {!snapshot.ready ? (
                <p
                  role="status"
                  className="border-l-2 border-[#BE6F37] pl-3 text-sm"
                >
                  The database update is required before setup can be saved.
                </p>
              ) : null}
              <fieldset
                disabled={busy || review || !snapshot.ready}
                className="grid gap-3 sm:grid-cols-3"
              >
                <label className="text-sm">
                  Required schedule
                  <select
                    value={track}
                    onChange={(e) => setTrack(e.target.value)}
                    className="mt-1 h-11 w-full rounded-md border border-[#BAC9C1] bg-white px-2"
                  >
                    <option value="">Choose schedule</option>
                    {snapshot.tracks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-sm">
                  Final transition month
                  <input
                    type="month"
                    value={month}
                    onChange={(e) => setMonth(e.target.value)}
                    className="mt-1 h-11 w-full rounded-md border border-[#BAC9C1] px-2"
                  />
                </label>
                <label className="text-sm">
                  Proposed monthly price ($)
                  <input
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    inputMode="decimal"
                    className="mt-1 h-11 w-full rounded-md border border-[#BAC9C1] px-2"
                  />
                </label>
              </fieldset>
              <p className="text-xs leading-5 text-[#657178]">
                New registrations use this schedule only. Existing families must
                accept their proposal. Each price can be changed before sending.
              </p>
              {review ? (
                <div className="space-y-3 border-l-2 border-[#17624F] pl-3">
                  <p className="text-sm">
                    Save the admission rule and transition setup? Current
                    students and subscriptions stay unchanged. No messages will
                    be sent.
                  </p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setReview(false)}
                    className={button}
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void configure()}
                    className={`${button} bg-[#17624F] text-white`}
                  >
                    {busy ? "Saving…" : "Save setup"}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={
                    !snapshot.ready ||
                    !track ||
                    !month ||
                    !Number.isSafeInteger(cents) ||
                    cents < (snapshot.program.isPaid ? 50 : 0) ||
                    cents > 1_000_000
                  }
                  onClick={() => setReview(true)}
                  className={`${button} border border-[#BAC9C1]`}
                >
                  Review setup
                </button>
              )}
              {outdated.length ? (
                <details className="border-y border-[#DDE5E0] py-3">
                  <summary className="cursor-pointer text-sm font-semibold text-[#845A1E]">
                    {outdated.length} applications on other schedules
                  </summary>
                  <p className="mt-2 text-xs leading-5">
                    Review these in Applications. Cancel or revise uncompleted
                    approvals before saving setup; close obsolete checkout links
                    through that workflow.
                  </p>
                  {applicationsHref ? (
                    <Link
                      href={applicationsHref}
                      onClick={onClose}
                      className="my-2 block text-sm font-semibold text-[#17624F] underline underline-offset-2"
                    >
                      Review applications
                    </Link>
                  ) : null}
                  {outdated.map((a) => (
                    <p key={a.id} className="mt-2 text-sm">
                      {a.name} · {a.status}
                    </p>
                  ))}
                </details>
              ) : null}
              {snapshot.program.trackId ? (
                <>
                  <div className="flex gap-2">
                    <input
                      aria-label="Search transition students"
                      placeholder="Search students"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      className="h-11 min-w-0 flex-1 rounded-md border border-[#BAC9C1] px-3"
                    />
                    <select
                      aria-label="Transition status"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                      className="h-11 rounded-md border border-[#BAC9C1] bg-white px-2"
                    >
                      <option value="all">All</option>
                      <option value="attention">Needs follow-up</option>
                      <option>Awaiting response</option>
                      <option>Accepted</option>
                      <option>Declined</option>
                      <option>Not sent</option>
                      <option>Already attending</option>
                      <option>Moved</option>
                    </select>
                  </div>
                  <p className="text-xs text-[#657178]">
                    {visible.length} students · No response leaves the current
                    arrangement unchanged.
                  </p>
                  <div className="divide-y divide-[#DDE5E0]">
                    {visible.map((s) => (
                      <button
                        type="button"
                        key={s.id}
                        onClick={() => setStudent(s)}
                        disabled={
                          (s.alreadyInSection && !s.change) ||
                          (s.alreadyInSection &&
                            Boolean(
                              s.change &&
                                ["applied", "cancelled", "declined"].includes(
                                  s.change.status,
                                ),
                            ))
                        }
                        className="press-feedback flex min-h-16 w-full items-center justify-between gap-3 py-3 text-left disabled:cursor-default"
                      >
                        <span className="min-w-0">
                          <strong className="block text-sm">{s.name}</strong>
                          <span className="text-xs text-[#657178]">
                            {s.tracks.join(", ") || "Schedule needs review"}
                            {s.amountCents != null
                              ? ` · ${money(s.amountCents)}/month`
                              : ""}
                          </span>
                        </span>
                        <span
                          className={`text-right text-xs font-semibold ${s.change && ["processing", "review", "cancelling"].includes(s.change.status) ? "text-[#845A1E]" : s.alreadyInSection || s.change?.accepted ? "text-[#17624F]" : "text-[#845A1E]"}`}
                        >
                          {status(s)}
                          {s.change?.effectiveAt ? (
                            <span className="mt-1 block font-normal">
                              {s.change.status === "awaiting_acceptance"
                                ? "Reply by "
                                : s.change.attendanceAppliedAt
                                  ? "Price "
                                  : ""}
                              {new Date(
                                s.change.status === "awaiting_acceptance"
                                  ? s.change.acceptBefore ||
                                    s.change.effectiveAt
                                  : s.change.effectiveAt,
                              ).toLocaleDateString("en-CA", {
                                timeZone: snapshot.program.timeZone,
                                month: "short",
                                day: "numeric",
                              })}
                            </span>
                          ) : null}
                          {!s.alreadyInSection ? " ›" : ""}
                        </span>
                      </button>
                    ))}
                  </div>
                  <p className="text-xs leading-5 text-[#657178]">
                    At the transition date, follow up on unresolved families.
                    End enrollment explicitly if they will not continue; no
                    automatic withdrawal or price increase occurs.
                  </p>
                </>
              ) : null}
            </>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-[#A63F29]">
              {error}
            </p>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
