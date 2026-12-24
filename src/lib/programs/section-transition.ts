import {
  billingMonth,
  billingMonthBounds,
  validBillingMonth,
} from "@/lib/finance/billing-month";

export type SectionPolicy = {
  required_program_track_id?: string | null;
  track_transition_month?: string | null;
  track_transition_price_cents?: number | null;
};

/** Admission choices only. Historical sections remain available to staff and schedules. */
export function admissionTracks<T extends { id: string; is_active?: boolean }>(
  program: SectionPolicy,
  tracks: T[],
): T[] {
  return tracks.filter(
    (t) =>
      t.is_active !== false &&
      (!program.required_program_track_id ||
        t.id === program.required_program_track_id),
  );
}

export function isSectionTransition(
  program: SectionPolicy,
  current: string[],
  selected: string[],
) {
  const target = program.required_program_track_id;
  return Boolean(
    target &&
      (current.length !== 1 || current[0] !== target) &&
      selected.length === 1 &&
      selected[0] === target,
  );
}

/** Attendance changes on confirmation; tuition changes at the next calendar renewal. */
export function immediateTransitionQuote(
  deadline: string,
  timeZone: string,
  nextRenewal: string | null,
  now = Date.now(),
) {
  if (!validBillingMonth(deadline))
    throw Error("The class transition deadline needs review.");
  const acceptBefore = new Date(
    billingMonthBounds(deadline, timeZone).start * 1000,
  ).toISOString();
  if (now >= Date.parse(acceptBefore))
    throw Error("The transition deadline has passed. Contact the class team.");
  const current = billingMonth(now, timeZone);
  const [year, month] = current.split("-").map(Number);
  const nextMonth = `${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, "0")}`;
  return {
    month: nextMonth,
    billingStartsAt: transitionRenewal(nextMonth, timeZone, nextRenewal, now),
    acceptBefore,
  };
}

/** Keep Stripe's existing UTC collection anchor on a later monthly renewal. */
export function transitionRenewal(
  month: string,
  timeZone: string,
  nextRenewal: string | null,
  now = Date.now(),
) {
  if (!validBillingMonth(month)) throw Error("Choose a transition month.");
  const bounds = billingMonthBounds(month, timeZone);
  if (bounds.start * 1000 <= now)
    throw Error("Choose a future transition month.");
  if (!nextRenewal) return new Date(bounds.start * 1000).toISOString();
  const next = new Date(nextRenewal);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hourCycle: "h23",
  }).formatToParts(next);
  const n = (key: string) => Number(parts.find((p) => p.type === key)?.value);
  if (
    !Number.isFinite(next.getTime()) ||
    n("day") !== 1 ||
    month < billingMonth(next, timeZone)
  )
    throw Error(
      "This subscription needs review before a calendar-month transition.",
    );
  if (month === billingMonth(next, timeZone)) return next.toISOString();
  // A fixed UTC monthly anchor must remain a renewal boundary, including across
  // daylight-saving changes. Unusual anchors require individual review.
  if (next.getUTCDate() !== 1)
    throw Error(
      "This billing anchor needs individual review before a later transition.",
    );
  const [year, number] = month.split("-").map(Number);
  const at = new Date(
    Date.UTC(
      year,
      number - 1,
      1,
      next.getUTCHours(),
      next.getUTCMinutes(),
      next.getUTCSeconds(),
    ),
  );
  const localDay = new Intl.DateTimeFormat("en-US", {
    timeZone,
    day: "numeric",
  }).format(at);
  if (Number(localDay) !== 1 || billingMonth(at, timeZone) !== month)
    throw Error(
      "This billing anchor needs individual review before a later transition.",
    );
  return at.toISOString();
}
