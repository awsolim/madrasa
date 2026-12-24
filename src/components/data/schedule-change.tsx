"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "@/components/layout/workspace-link";
import { loadCachedSession } from "@/lib/client-cache";
import {
  invalidatePrivateSnapshots,
  invalidateQueryPrefix,
} from "@/lib/query-cache";
import {
  useModalFocusTrap,
  useHideMobileChromeWhileMounted,
} from "@/hooks/use-modal-behavior";
import { supportPortalRuntime } from "@/lib/support-view/portal-runtime";
import { SUPPORT_READ_ONLY } from "@/lib/support-view/portal-client";
import {
  useWorkspacePathname,
  useWorkspaceRouter,
} from "@/components/layout/workspace-navigation";
import { previousNavigationOrigin } from "@/lib/navigation-origin";
import { HelpContactDialog } from "@/components/help/help-contact-dialog";
import { transitionContinueExplanation, transitionDeclineExplanation, transitionPolicyIntroduction, transitionReplyBy } from "@/lib/programs/transition-message";

type Change = {
  attendanceOnAcceptance?: boolean;
  attendanceAppliedAt?: string | null;
  billingStartsAt?: string;
  transitionMonth?: string | null;
  transitionDeadlineMonth?: string | null;
  acceptBefore?: string | null;
  contact?: { email: string; phone: string; phoneLabel: string } | null;
  id: string;
  status: string;
  programId: string;
  studentId: string;
  effectiveAt: string;
  programTitle: string;
  studentName: string;
  fromNames: string[];
  toNames: string[];
  oldAmountCents: number;
  amountCents: number;
  paymentType: string;
  priceChanged: boolean;
  timeZone: string;
  error: string | null;
};
type Preview = {
  transitionMonth?: string | null;
  transitionPriceCents?: number | null;
  billingStartsAt?: string;
  enrollmentId: string;
  tracks: { id: string; name: string }[];
  currentTracks: string[];
  amountCents: number;
  priceEditable: boolean;
  renewalAt: string | null;
  timeZone: string;
  paymentType: string;
  snapshot: unknown;
};
const button =
  "press-feedback min-h-11 rounded-md px-3 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F] disabled:opacity-40";
const money = (n: number) =>
  new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(
    n / 100,
  );
const date = (s: string, z: string) =>
  new Date(s).toLocaleString("en-CA", {
    timeZone: z,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
const statusLabel: Record<string, string> = {
  awaiting_acceptance: "Awaiting acceptance",
  processing: "Saving change",
  scheduled: "Scheduled",
  applied: "Applied",
  declined: "Declined",
  cancelled: "Cancelled",
  cancelling: "Cancelling",
  review: "Teacher review needed",
};
export { statusLabel as scheduleChangeStatusLabels };
export async function scheduleChangeRequest<T>(
  path: string,
  body?: object,
): Promise<T> {
  const support = supportPortalRuntime();
  if (support) {
    if (body) throw Error(SUPPORT_READ_ONLY);
    const params = new URLSearchParams(path),
      id = params.get("id");
    if (params.get("slug") && params.get("slug") !== support.slug)
      throw Error("Masjid unavailable.");
    if (id) {
      const r = await support.client
        .from("reviewed_schedule_changes")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (r.error || !r.data) throw Error("Schedule change unavailable.");
      return { change: r.data } as T;
    }
    const r = await support.client
      .from("reviewed_schedule_changes")
      .select("*")
      .in("status", [
        "awaiting_acceptance",
        "processing",
        "scheduled",
        "review",
      ]);
    if (r.error) throw Error("Schedule changes unavailable.");
    return { changes: r.data } as T;
  }
  const session = await loadCachedSession();
  if (!session) throw Error("Please sign in again.");
  const response = await fetch(`/api/schedule-changes${path}`, {
    method: body ? "POST" : "GET",
    signal: AbortSignal.timeout(45000),
    headers: {
      authorization: `Bearer ${session.access_token}`,
      "content-type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Could not update the schedule.");
  return data;
}
function changed() {
  for (const key of [
    "teacher-roster:",
    "applications:",
    "finances:",
    "students:",
    "student-inbox:",
    "teacher-inbox:",
    "student-activity:",
  ]) {
    invalidatePrivateSnapshots(key);
    invalidateQueryPrefix(key);
  }
  window.dispatchEvent(new Event("tareeqah:notifications-changed"));
}
function Comparison({ change: c }: { change: Change }) {
  return (
    <dl className="space-y-3 text-sm">
      <div>
        <dt className="text-[#657178]">Schedule</dt>
        <dd className="mt-1">
          <span className="text-[#657178]">
            {c.fromNames.join(", ") || "Current schedule"}
          </span>
          <span aria-hidden> → </span>
          <strong>{c.toNames.join(", ")}</strong>
        </dd>
      </div>
      <div>
        <dt className="text-[#657178]">
          {c.paymentType === "annual"
            ? "Annual tuition"
            : c.paymentType === "monthly"
              ? "Monthly tuition"
              : "Payment"}
        </dt>
        <dd className="mt-1 font-semibold">
          {["cancelled", "declined"].includes(c.status) ? (
            `${money(c.oldAmountCents)} · unchanged`
          ) : c.priceChanged ? (
            <>
              <span className="font-normal text-[#657178]">
                {money(c.oldAmountCents)} →{" "}
              </span>
              {money(c.amountCents)}
            </>
          ) : (
            `${money(c.amountCents)} · unchanged`
          )}
        </dd>
      </div>
      <div>
        <dt className="text-[#657178]">
          {c.attendanceOnAcceptance ? "Attendance" : "Starts"}
        </dt>
        <dd className="mt-1 font-semibold">
          {c.attendanceOnAcceptance
            ? c.attendanceAppliedAt
              ? `Active since ${date(c.attendanceAppliedAt, c.timeZone)}`
              : c.status === "awaiting_acceptance"
                ? "Immediately on confirmation"
                : ["processing", "review", "scheduled"].includes(c.status)
                  ? "Confirmation is being completed"
                  : "Unchanged"
            : date(c.effectiveAt, c.timeZone)}
        </dd>
      </div>
      {c.attendanceOnAcceptance &&
      c.priceChanged &&
      !["cancelled", "declined"].includes(c.status) ? (
        <div>
          <dt className="text-[#657178]">New monthly price starts</dt>
          <dd className="mt-1 font-semibold">
            {new Intl.DateTimeFormat("en-CA", { dateStyle: "long", timeZone: c.timeZone }).format(new Date(c.billingStartsAt || c.effectiveAt))}
          </dd>
        </div>
      ) : null}
      <div>
        <dt className="text-[#657178]">Charge for this change</dt>
        <dd className="mt-1 font-semibold">$0.00</dd>
      </div>
    </dl>
  );
}

export function ScheduleChangeDialog({
  programId,
  studentId,
  onClose,
  onSaved,
  requestId,
  initialTrackIds,
}: {
  programId: string;
  studentId: string;
  onClose: () => void;
  onSaved: () => void;
  requestId?: string;
  initialTrackIds?: string[];
}) {
  const [preview, setPreview] = useState<Preview | null>(null),
    [pending, setPending] = useState<Change | null>(null),
    [tracks, setTracks] = useState<string[]>([]),
    [amount, setAmount] = useState(""),
    [effective, setEffective] = useState("now"),
    [when, setWhen] = useState("");
  const [review, setReview] = useState(false),
    [attempted, setAttempted] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [saved, setSaved] = useState(false),
    [warning, setWarning] = useState<string | null>(null);
  const [openedAt] = useState(Date.now);
  const operation = useRef<string | null>(null),
    ref = useRef<HTMLDivElement>(null);
  const close = () => {
    if (!busy) onClose();
  };
  useModalFocusTrap(ref, true, close);
  useHideMobileChromeWhileMounted();
  useEffect(() => {
    let active = true;
    void scheduleChangeRequest<{ preview?: Preview; pending?: Change }>(
      `?programId=${programId}&studentId=${studentId}${requestId ? `&changeId=${requestId}` : ""}`,
    )
      .then((r) => {
        if (!active) return;
        if (r.pending) setPending(r.pending);
        if (r.preview) {
          setPreview(r.preview);
          setTracks(
            initialTrackIds ||
              (r.preview.transitionMonth
                ? r.preview.tracks.map((t) => t.id)
                : r.preview.currentTracks),
          );
          setAmount(
            (
              (r.preview.transitionMonth && r.preview.priceEditable
                ? (r.preview.transitionPriceCents ?? r.preview.amountCents)
                : r.preview.amountCents) / 100
            ).toFixed(2),
          );
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [programId, studentId, initialTrackIds, requestId]);
  const cents = /^\d+(\.\d{1,2})?$/.test(amount)
    ? Math.round(Number(amount) * 100)
    : NaN;
  const priceChanged = preview && cents !== preview.amountCents;
  const valid =
    preview &&
    tracks.length > 0 &&
    Number.isSafeInteger(cents) &&
    cents >= 0 &&
    cents <= 1_000_000 &&
    (!priceChanged || (preview.priceEditable && cents >= 50)) &&
    (preview.transitionMonth
      ? Boolean(preview.billingStartsAt)
      : priceChanged || effective === "now" || Boolean(when));
  async function save() {
    if (!preview || !valid || busy) return;
    setBusy(true);
    setAttempted(true);
    setError(null);
    operation.current ??= requestId || crypto.randomUUID();
    try {
      const r = await scheduleChangeRequest<{
        change: Change;
        warning: string | null;
      }>("", {
        action: "create",
        id: operation.current,
        programId,
        studentId,
        confirmed: true,
        snapshot: preview.snapshot,
        trackIds: tracks,
        amountCents: cents,
        effectiveAt: preview.transitionMonth
          ? preview.billingStartsAt
          : priceChanged
            ? preview.renewalAt
            : effective === "now"
              ? "now"
              : new Date(when).toISOString(),
      });
      setPending(r.change);
      setSaved(true);
      setWarning(r.warning);
      changed();
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the change.");
    } finally {
      setBusy(false);
    }
  }
  async function cancel(action = "cancel") {
    if (!pending || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await scheduleChangeRequest<{ change: Change }>("", {
        action,
        id: pending.id,
      });
      setPending(r.change);
      changed();
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not cancel the change.");
    } finally {
      setBusy(false);
    }
  }
  return createPortal(
    <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-black/35 p-4">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-change-title"
        tabIndex={-1}
        className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-xl bg-white text-[#26323A] outline-none"
      >
        <h2
          id="schedule-change-title"
          className="border-b border-[#E2E8E4] px-5 py-4 text-lg font-semibold"
        >
          Change schedule
        </h2>
        <div className="space-y-4 overflow-y-auto p-5">
          {pending ? (
            <>
              <p role="status" className="font-semibold text-[#17624F]">
                {pending.status === "awaiting_acceptance" &&
                Date.parse(pending.acceptBefore || pending.effectiveAt) <=
                  openedAt
                  ? "Start date passed — review needed"
                  : statusLabel[pending.status] || pending.status}
              </p>
              <Comparison change={pending} />
              {pending.status === "review" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void cancel("retry")}
                  className={`${button} border border-[#BCC9C2]`}
                >
                  Recheck change
                </button>
              ) : null}
              {pending.attendanceAppliedAt ? (
                <p className="text-sm text-[#657178]">
                  Both-day attendance is already active. Cancelling here only
                  cancels the future price change.
                </p>
              ) : null}
              {pending.error ? (
                <p className="text-sm text-[#9A4F25]">
                  {pending.error} Open this change again after checking the
                  payment arrangement.
                </p>
              ) : null}
              {[
                "awaiting_acceptance",
                "processing",
                "scheduled",
                "review",
              ].includes(pending.status) ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void cancel()}
                  className={`${button} border border-[#D2B5AA] text-[#9A4F25]`}
                >
                  {busy
                    ? "Cancelling…"
                    : pending.attendanceAppliedAt
                      ? "Cancel future price change"
                      : "Cancel proposed change"}
                </button>
              ) : null}
            </>
          ) : preview ? (
            <>
              <fieldset disabled={busy || review} className="space-y-2">
                <legend className="mb-2 text-sm font-semibold">Schedule</legend>
                {preview.tracks.map((t) => (
                  <label
                    key={t.id}
                    className="flex min-h-10 items-center gap-3 text-sm"
                  >
                    <input
                      type="checkbox"
                      checked={tracks.includes(t.id)}
                      onChange={(e) =>
                        setTracks((v) =>
                          e.target.checked
                            ? [...v, t.id]
                            : v.filter((id) => id !== t.id),
                        )
                      }
                      className="h-4 w-4 accent-[#17624F]"
                    />
                    {t.name}
                  </label>
                ))}
              </fieldset>
              <label className="block text-sm font-semibold">
                {preview.paymentType === "annual"
                  ? "Annual tuition ($)"
                  : preview.paymentType === "monthly"
                    ? "Monthly tuition ($)"
                    : "Agreed price ($)"}
                <input
                  disabled={busy || review || !preview.priceEditable}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  inputMode="decimal"
                  className="mt-2 h-11 w-full rounded-md border border-[#BCC9C2] px-3 disabled:bg-[#F3F6F4]"
                />
              </label>
              {!preview.priceEditable ? (
                <p className="text-xs text-[#657178]">
                  This change keeps the current payment arrangement. Other
                  pricing changes need a separate payment review.
                </p>
              ) : null}
              {preview.transitionMonth ? (
                <div className="space-y-2 text-sm">
                  <p>
                    <strong>Attendance:</strong> Both days, immediately on
                    confirmation.
                  </p>
                  <p>
                    <strong>New tuition:</strong> The next first of the month
                    after confirmation.
                  </p>
                  <p className="text-xs text-[#657178]">
                    If confirmed now:{" "}
                    {preview.billingStartsAt
                      ? date(preview.billingStartsAt, preview.timeZone)
                      : "Needs review"}
                    . No additional charge for the current month.
                  </p>
                </div>
              ) : priceChanged ? (
                <p className="text-sm">
                  Starts at renewal:{" "}
                  <strong>
                    {preview.renewalAt
                      ? date(preview.renewalAt, preview.timeZone)
                      : "Unavailable"}
                  </strong>
                </p>
              ) : (
                <label className="block text-sm font-semibold">
                  Starts
                  <select
                    disabled={busy || review}
                    value={effective}
                    onChange={(e) => setEffective(e.target.value)}
                    className="mt-2 h-11 w-full rounded-md border border-[#BCC9C2] bg-white px-3"
                  >
                    <option value="now">Immediately</option>
                    <option value="later">
                      Choose date and time (device time)
                    </option>
                  </select>
                  {effective === "later" ? (
                    <input
                      type="datetime-local"
                      disabled={busy || review}
                      value={when}
                      onChange={(e) => setWhen(e.target.value)}
                      className="mt-2 h-11 w-full rounded-md border border-[#BCC9C2] px-3"
                    />
                  ) : null}
                </label>
              )}
              {review ? (
                <p className="border-l-2 border-[#17624F] pl-3 text-sm">
                  {preview.transitionMonth || cents > preview.amountCents
                    ? "The family must accept before anything changes."
                    : "The family will be notified."}{" "}
                  {priceChanged
                    ? "Current-month payments stay unchanged."
                    : "Billing stays unchanged."}
                </p>
              ) : null}
            </>
          ) : !error ? (
            <p role="status" className="flex items-center gap-2 text-sm">
              <span
                aria-hidden
                className="h-4 w-4 animate-spin rounded-full border-2 border-[#D3DED8] border-t-[#17624F]"
              />
              Checking schedule…
            </p>
          ) : null}
          {warning ? (
            <p role="status" className="text-sm text-[#845A1E]">
              {warning}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-[#9A4F25]">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2 border-t border-[#E2E8E4] px-5 py-3">
          <button
            type="button"
            disabled={busy}
            onClick={
              review && !attempted && !pending ? () => setReview(false) : close
            }
            className={button}
          >
            {pending || saved
              ? "Done"
              : review && !attempted
                ? "Back"
                : "Close"}
          </button>
          {preview && !pending ? (
            <button
              type="button"
              disabled={!valid || busy}
              onClick={() => (review ? void save() : setReview(true))}
              className={`${button} bg-[#17624F] text-white`}
            >
              {busy
                ? "Saving…"
                : review
                  ? preview.transitionMonth || cents > preview.amountCents
                    ? "Send for acceptance"
                    : "Confirm change"
                  : "Review"}
            </button>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function FamilyScheduleChange({
  changeId,
  slug,
}: {
  changeId: string;
  slug: string;
}) {
  const router = useWorkspaceRouter(),
    pathname = useWorkspacePathname();
  const [helpOpen, setHelpOpen] = useState(false);
  const [change, setChange] = useState<Change | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const [openedAt] = useState(Date.now);
  useEffect(() => {
    let active = true;
    void scheduleChangeRequest<{ change: Change }>(
      `?id=${changeId}&slug=${encodeURIComponent(slug)}`,
    )
      .then((r) => {
        if (active) setChange(r.change);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [changeId, slug]);
  async function respond(action: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await scheduleChangeRequest<{ change: Change }>("", {
        action,
        id: changeId,
        slug,
        billingStartsAt: change?.billingStartsAt,
      });
      setChange(r.change);
      changed();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not confirm the change.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mx-auto max-w-lg space-y-5 px-5 py-6 pb-32">
      <button
        type="button"
        className={`${button} -ml-3 text-[#17624F]`}
        onClick={() =>
          void loadCachedSession().then((session) => {
            if (previousNavigationOrigin(pathname, session?.user.id ?? "guest"))
              router.back();
            else router.replace(`/m/${slug}/portal/inbox`);
          })
        }
      >
        ‹ Back
      </button>
      <h1 className="text-2xl font-semibold">
        {change?.transitionMonth
          ? "One-day attendance is ending"
          : "Schedule change"}
      </h1>
      {change ? (
        <>
          <div>
            <h2 className="text-lg font-semibold">{change.studentName}</h2>
            <p className="text-sm text-[#657178]">{change.programTitle}</p>
          </div>
          {change.transitionMonth ? (
            <p className="text-sm leading-6 text-[#52616A]">
              {transitionPolicyIntroduction(change.programTitle, change.acceptBefore || undefined, change.timeZone)}
            </p>
          ) : null}
          <Comparison change={change} />
          {change.status === "awaiting_acceptance" &&
          change.transitionMonth &&
          change.acceptBefore ? (
            <p className="text-sm font-medium">
              Please respond by{" "}
              {transitionReplyBy(change.acceptBefore, change.timeZone)}
              .
            </p>
          ) : null}
          <p role="status" className="font-semibold text-[#17624F]">
            {change.status === "awaiting_acceptance" &&
            Date.parse(change.acceptBefore || change.effectiveAt) <= openedAt
              ? "Response deadline passed — contact the class team"
              : change.attendanceAppliedAt && change.status === "scheduled"
                ? "Both-day attendance active · new price scheduled"
                : change.transitionMonth && change.status === "awaiting_acceptance"
                  ? "Your response is needed"
                  : statusLabel[change.status] || change.status}
          </p>
          {change.status === "awaiting_acceptance" ? (
            <>
              {change.transitionMonth ? <div className="space-y-4 border-t border-[#DDE5E0] pt-4 text-sm leading-6">
                <div><h2 className="font-semibold">Continue on both days</h2><p className="mt-1 text-[#52616A]">{transitionContinueExplanation}</p></div>
                <div><h2 className="font-semibold">Do not continue</h2><p className="mt-1 text-[#52616A]">{transitionDeclineExplanation}</p></div>
              </div> : null}
              <p className="text-sm text-[#657178]">
                {change.attendanceOnAcceptance
                  ? "Your current-month tuition stays unchanged. The new tuition starts on the date shown above."
                  : "Your current schedule and price stay unchanged until the displayed start date."}{" "}
                Confirming does not charge you now. Existing unpaid bills remain
                due.
              </p>
              <div className="flex gap-3">
                <button
                  type="button"
                  disabled={
                    busy ||
                    Date.parse(change.acceptBefore || change.effectiveAt) <=
                      openedAt
                  }
                  onClick={() => void respond("accept")}
                  className={`${button} bg-[#17624F] text-white`}
                >
                  {busy
                    ? "Saving…"
                    : change.transitionMonth
                      ? "Confirm and continue"
                      : "Accept change"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void respond("decline")}
                  className={`${button} border border-[#BCC9C2]`}
                >
                  {change.transitionMonth ? "I won’t continue" : "Decline"}
                </button>
              </div>
            </>
          ) : null}
          {change.status === "cancelled" && change.attendanceAppliedAt ? (
            <p className="text-sm text-[#52616A]">
              The future price change was cancelled. Both-day attendance remains
              active; contact the class team about tuition.
            </p>
          ) : null}
          {change.status === "declined" && change.transitionMonth ? (
            <p className="text-sm leading-6 text-[#52616A]">
              Your decision has been recorded. Contact the class team to confirm
              your last class and final billing.
            </p>
          ) : null}
          {change.contact ? (
            <div className="border-t border-[#DDE5E0] pt-4 text-sm">
              <p className="font-semibold">Questions about this change?</p>
              <p className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
                <a
                  href={`mailto:${change.contact.email}?subject=${encodeURIComponent(change.programTitle + " · " + change.studentName)}`}
                  className="text-[#17624F] underline underline-offset-2"
                >
                  Email the class team
                </a>
                <a
                  href={`tel:${change.contact.phone}`}
                  className="text-[#17624F] underline underline-offset-2"
                >
                  {change.contact.phoneLabel}
                </a>
              </p>
            </div>
          ) : null}
        </>
      ) : !error ? (
        <p role="status" className="flex items-center gap-2">
          <span
            aria-hidden
            className="h-4 w-4 animate-spin rounded-full border-2 border-[#D3DED8] border-t-[#17624F]"
          />
          Loading change…
        </p>
      ) : null}
      {error ? (
        <div>
          <p role="alert" className="text-sm text-[#9A4F25]">
            {error}
          </p>
          <button
            type="button"
            onClick={() => setHelpOpen(true)}
            className="press-feedback mt-2 min-h-11 rounded-md text-sm font-semibold text-[#17624F] underline underline-offset-2"
          >
            Report a problem
          </button>
        </div>
      ) : null}
      {error ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setError(null);
            void scheduleChangeRequest<{ change: Change }>(
              `?id=${changeId}&slug=${encodeURIComponent(slug)}`,
            )
              .then((r) => setChange(r.change))
              .catch((e) => setError(e.message));
          }}
          className={`${button} border border-[#BCC9C2]`}
        >
          Reload terms
        </button>
      ) : null}
      {helpOpen ? (
        <HelpContactDialog
          initialCategory="problem"
          reference={`schedule:${changeId}`}
          onClose={() => setHelpOpen(false)}
        />
      ) : null}
    </section>
  );
}

export function ScheduleChangeInbox({ slug }: { slug: string }) {
  const [changes, setChanges] = useState<Change[]>([]),
    [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    const load = () => {
      void scheduleChangeRequest<{ changes: Change[] }>(
        `?slug=${encodeURIComponent(slug)}`,
      )
        .then((r) => {
          if (active) {
            setChanges(r.changes);
            setError(false);
          }
        })
        .catch(() => {
          if (active) setError(true);
        });
    };
    load();
    window.addEventListener("tareeqah:notifications-changed", load);
    return () => {
      active = false;
      window.removeEventListener("tareeqah:notifications-changed", load);
    };
  }, [slug]);
  if (error)
    return (
      <p
        role="status"
        className="border-l-2 border-[#BE6F37] px-3 py-2 text-sm text-[#845A1E]"
      >
        Schedule changes could not be checked. Reload to try again.
      </p>
    );
  if (!changes.length) return null;
  return (
    <section className="border-b border-[#DDE5E0] pb-3">
      <h2 className="mb-2 font-semibold">Schedule changes</h2>
      {changes.map((c) => (
        <Link
          key={c.id}
          href={`/m/${slug}/portal/schedule-changes/${c.id}`}
          className="press-feedback flex min-h-16 items-center justify-between gap-3 border-t border-[#E2E8E4] py-3"
        >
          <span>
            <strong className="block text-sm">
              {c.studentName} · {c.programTitle}
            </strong>
            <span
              className={`text-sm ${c.status === "awaiting_acceptance" ? "font-semibold text-[#9A4F25]" : "text-[#657178]"}`}
            >
              {c.transitionMonth && c.status === "awaiting_acceptance" ? `One-day attendance is ending · Reply by ${transitionReplyBy(c.acceptBefore || c.effectiveAt, c.timeZone)}` : statusLabel[c.status] || c.status}
            </span>
          </span>
          <span aria-hidden>›</span>
        </Link>
      ))}
    </section>
  );
}
