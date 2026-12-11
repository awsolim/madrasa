export type MonthTuitionInvoice = {
  id: string; status: string | null; totalCents: number; paidCents: number;
  remainingCents: number; creditedCents: number; canCredit: boolean;
};
export type MonthTuitionSnapshot = {
  source: "registration" | "subscription";
  month: string; firstMonth: string; currentMonth: string; timeZone: string;
  tuitionCents: number; paidCents: number; monthlyCents: number;
  programTitle: string; studentName: string;
  requestId: string | null; termsId: string | null; subscriptionId: string | null;
  customerId: string | null; accountId: string | null; previousId: string | null;
  invoices: MonthTuitionInvoice[];
  opening: import("./opening-tuition").OpeningTuition | null;
  needsExactAgreement: boolean; fingerprint: string;
};
export type MonthTuitionChange = MonthTuitionSnapshot & {
  desiredCents: number; credits: Array<{ invoiceId: string; amountCents: number }>;
};
export type MonthTuitionPreview = Pick<MonthTuitionSnapshot, "source" | "month" | "firstMonth" | "currentMonth" | "tuitionCents" | "paidCents" | "monthlyCents" | "programTitle" | "studentName" | "fingerprint" | "needsExactAgreement"> & {
  pendingOperationId?: string; pendingMonth?: string;
};

export function monthTuitionChange(snapshot: MonthTuitionSnapshot, desiredCents: number): MonthTuitionChange {
  if (!Number.isSafeInteger(desiredCents) || desiredCents < 0 || desiredCents > 1_000_000 || (desiredCents > 0 && desiredCents < 50)) throw new Error("Enter $0 or tuition of at least $0.50.");
  if (desiredCents < snapshot.paidCents) throw new Error("This is less than the amount already paid. Review a refund separately; this action never refunds money.");
  if (desiredCents === snapshot.tuitionCents && !snapshot.needsExactAgreement) throw new Error("Tuition is unchanged.");
  if (snapshot.source === "subscription" && desiredCents > snapshot.tuitionCents && desiredCents-snapshot.tuitionCents < 50) throw new Error("An additional online payment must be at least $0.50. Review smaller differences separately.");
  let reduction = Math.max(0, snapshot.tuitionCents - desiredCents);
  const credits: MonthTuitionChange["credits"] = [];
  if (snapshot.source === "subscription") {
    for (const invoice of [...snapshot.invoices].reverse()) {
      if (!reduction) break;
      if (!invoice.canCredit || !["open", "uncollectible"].includes(invoice.status ?? "")) continue;
      const amount = Math.min(reduction, invoice.remainingCents);
      if (amount > 0) { credits.push({ invoiceId: invoice.id, amountCents: amount }); reduction -= amount; }
    }
    if (reduction) throw new Error("This month's credits or payments need individual review before tuition can be reduced.");
  }
  return { ...snapshot, desiredCents, credits };
}
