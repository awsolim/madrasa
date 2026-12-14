export type PaymentBill = {
  id: string; number: string | null; status: string; currency: string;
  totalCents: number; paidCents: number; remainingCents: number;
  createdAt: string; dueAt: string | null; paidAt: string | null;
  periods: Array<{ start: string; end: string }>; coverageVerified: boolean;
  settlement: "waiver" | "external" | null; refundedCents: number; creditedCents: number;
  nextRetryAt: string | null; lastReminderAt: string | null;
};
export type PaymentAttempt = { id: string; at: string; status: "failed" | "paid" | "pending"; reason: string | null };
export type PaymentBillDetails = { bill: PaymentBill; attempts: PaymentAttempt[]; attemptsComplete: boolean; reason: string | null; instruction: string | null; processing: boolean };
export type PaymentBillHistory = { bills: PaymentBill[]; complete: boolean; focusInvoiceId: string | null };

export function paymentBillLabel(bill: PaymentBill) {
  if (bill.status === "void") return "Voided";
  if (bill.status === "draft") return "Preparing";
  if (bill.status === "paid") {
    if (bill.refundedCents >= bill.paidCents && bill.refundedCents > 0) return "Refunded";
    if (bill.refundedCents > 0) return "Partly refunded";
    if (bill.settlement === "external") return "Paid externally";
    if (bill.settlement === "waiver") return "Waived";
    return bill.paidCents > 0 ? "Paid" : "Settled";
  }
  return bill.remainingCents > 0 ? "Unpaid" : "Review needed";
}

export function reportedPaymentFailure(error?: { code?: string | null; decline_code?: string | null; message?: string | null } | null): string | null {
  if (!error) return null;
  const code = error.decline_code || error.code;
  if (code === "insufficient_funds") return "Bank reported insufficient funds.";
  if (code === "expired_card") return "The saved card has expired.";
  if (code === "authentication_required") return "The bank requires the payer to approve this payment.";
  if (code === "incorrect_cvc") return "The card security code was rejected.";
  if (code === "card_declined" || code === "generic_decline" || code === "do_not_honor") return "The bank declined the payment without a specific reason.";
  if (/connection.*Link account.*closed/i.test(error.message || "")) return "The saved Link connection no longer works.";
  return error.message || null;
}

export function paymentResolution(bill: PaymentBill, reason: string | null, processing: boolean) {
  if (processing) return "A payment is processing. Wait for confirmation before collecting again.";
  if (bill.status === "uncollectible" && bill.remainingCents > 0) return "Director: review this outstanding bill before arranging collection. Do not start another subscription.";
  if (bill.status !== "open" || bill.remainingCents <= 0) return null;
  if (/insufficient funds/i.test(reason || "")) return "Payer: add funds or use another payment method, then pay the outstanding bill. Updating the saved method alone does not settle this bill.";
  if (/approve this payment/i.test(reason || "")) return "Payer: open the payment link and complete the bank’s approval.";
  if (/expired|security code|Link connection/i.test(reason || "")) return "Payer: replace the saved payment method and pay the outstanding bill.";
  return "Payer: open the payment link to pay this bill. Check the payment method or contact the bank if it fails again.";
}
