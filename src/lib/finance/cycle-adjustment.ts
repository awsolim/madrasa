export type CycleAdjustmentKind = "waiver" | "external";
export type CycleAdjustmentChoice = {
  key: string; target: "invoice" | "next" | "opening"; month: string;
  amountCents: number; currency: string; periodStart: string; periodEnd: string;
  subscriptionId: string | null; invoiceId: string | null; requestId: string | null;
  fingerprint: string;
};
export type CycleAdjustmentRecord = {
  id: string; program_id: string; student_profile_id: string; actor_profile_id: string;
  target_key: string; target: CycleAdjustmentChoice["target"]; kind: CycleAdjustmentKind;
  month: string; amount_cents: number; currency: string; period_start: string; period_end: string;
  reason: string; received_on: string | null; enrollment_request_id: string | null;
  stripe_subscription_id: string | null; stripe_account_id: string | null; stripe_invoice_id: string | null;
  provider_ref: string | null; status: "processing" | "scheduled" | "applied" | "review";
  lease_until: string | null; created_at: string; applied_at: string | null;
};

/** An exception only changes wording after Stripe independently verifies settlement. */
export function cycleSettlementLabel(kind: CycleAdjustmentKind) {
  return kind === "external" ? "Paid externally" : "Waived";
}
