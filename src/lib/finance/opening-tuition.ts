import { billingMonth, billingMonthBounds, validBillingMonth } from "./billing-month";

export type OpeningTuition = { month: string; amountCents: number; settlement: "due" | "waiver" | "external"; monthAmounts?: Record<string, number> };
export type OpeningTuitionMonth = { month: string; amountCents: number; settlement: OpeningTuition["settlement"]; start: number; end: number };
const MAX_MONTHS = 12;

export function parseOpeningTuition(value: unknown): OpeningTuition | null {
  if (value == null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("Choose valid opening tuition.");
  const row = value as Record<string, unknown>;
  if (!validBillingMonth(row.month) || !Number.isSafeInteger(row.amountCents) || Number(row.amountCents) < 0 || Number(row.amountCents) > 1_000_000
    || !["due", "waiver", "external"].includes(String(row.settlement))) throw new Error("Enter a valid first month, amount and payment status.");
  if (row.settlement === "due" && Number(row.amountCents) < 50) throw new Error("Use Waived for a $0 first month; otherwise enter at least $0.50.");
  let monthAmounts: Record<string, number> | undefined;
  if (row.monthAmounts !== undefined) {
    if (!row.monthAmounts || typeof row.monthAmounts !== "object" || Array.isArray(row.monthAmounts) || Object.keys(row.monthAmounts).length > MAX_MONTHS) throw new Error("Monthly tuition changes need review.");
    monthAmounts = {};
    for (const [month, amount] of Object.entries(row.monthAmounts)) {
      if (!validBillingMonth(month) || month <= row.month || !Number.isSafeInteger(amount) || Number(amount) < 0 || Number(amount) > 1_000_000 || (Number(amount) > 0 && Number(amount) < 50)) throw new Error("Enter valid monthly tuition.");
      monthAmounts[month] = Number(amount);
    }
  }
  return { month: row.month, amountCents: Number(row.amountCents), settlement: row.settlement as OpeningTuition["settlement"], ...(monthAmounts ? { monthAmounts } : {}) };
}

export function monthOffset(month: string, offset: number) {
  if (!validBillingMonth(month) || !Number.isInteger(offset)) throw new Error("Invalid billing month.");
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number - 1 + offset, 1)).toISOString().slice(0, 7);
}

export function openingTuitionPlan(policy: OpeningTuition, monthlyCents: number, timeZone: string, now = new Date(), billingMonths?: number | null, enforceCheckoutWindow = true) {
  const current = billingMonth(now, timeZone);
  if (policy.month > current) throw new Error("The first month cannot be in the future.");
  const months: OpeningTuitionMonth[] = [];
  for (let month = policy.month; month <= current; month = monthOffset(month, 1)) {
    if (months.length === MAX_MONTHS) throw new Error("More than 12 months need review. Contact the class director.");
    const first = month === policy.month;
    const amount = first ? policy.amountCents : policy.monthAmounts?.[month] ?? monthlyCents;
    months.push({ month, amountCents: amount, settlement: first ? policy.settlement : amount === 0 ? "waiver" : "due", ...billingMonthBounds(month, timeZone) });
  }
  if (!Number.isSafeInteger(monthlyCents) || monthlyCents < 50 || monthlyCents > 1_000_000) throw new Error("Enter a valid monthly price.");
  if (billingMonths && months.length > billingMonths) throw new Error("The approved billing period has ended. Ask the director to review registration.");
  const totalCents = months.reduce((sum, month) => sum + (month.settlement === "due" ? month.amountCents : 0), 0);
  const monthEnd = billingMonthBounds(current, timeZone).end;
  // Checkout is tied to this calendar month. An old quote must not omit a newly
  // due month if the parent leaves Stripe open across the month boundary.
  if (enforceCheckoutWindow && monthEnd - now.getTime() / 1000 < 31 * 60) throw new Error("The billing month is closing. Please return after midnight to see the updated total.");
  return { months, totalCents, currentMonth: current, nextMonth: monthOffset(current, 1), noFutureCharges: Boolean(billingMonths && months.length === billingMonths), expiresAt: Math.floor(Math.min(now.getTime() / 1000 + 23 * 3600, monthEnd - 1)) };
}

export function openingTuitionMetadata(policy: OpeningTuition, monthlyCents: number, timeZone: string, through: string) {
  return JSON.stringify({ ...policy, monthlyCents, timeZone, through });
}

/** Consent to this agreement, not only its total: two months can change in
 * opposite directions while the total stays the same. No secret is involved. */
export function openingTuitionAgreement(policy: OpeningTuition, monthlyCents: number, timeZone: string, billingMonths: number | null | undefined, termsId: string) {
  return JSON.stringify([termsId, policy.month, policy.amountCents, policy.settlement, Object.entries(policy.monthAmounts ?? {}).sort(([a],[b])=>a.localeCompare(b)), monthlyCents, timeZone, billingMonths ?? null]);
}

/** Reconstruct only server-authored, bounded tuition dates from Stripe metadata. */
export function readOpeningTuitionMetadata(value: string | undefined): OpeningTuitionMonth[] | null {
  if (!value) return null;
  try {
    const row = JSON.parse(value), policy = parseOpeningTuition(row);
    if (!policy || !validBillingMonth(row.through) || row.through < policy.month) return null;
    const plan = openingTuitionPlan(policy, row.monthlyCents, row.timeZone, new Date(billingMonthBounds(row.through, row.timeZone).start * 1000 + 86400_000));
    return plan.months;
  } catch { return null; }
}
