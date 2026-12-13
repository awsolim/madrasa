import type { BillingCheck } from "./billing-check";

/** Simple wording retains the distinction between payment, waiver and uncertainty. */
export function simpleBillingStatus(check: BillingCheck): { label: string; tone: "paid" | "unpaid" | "check" } {
  if(check.bills.length)return {label:"Payment overdue",tone:"unpaid"};
  if(check.label === "Billing stopped")return {label:"Billing stopped",tone:"check"};
  if(check.group!=="current")return {label:"Could not verify",tone:"check"};
  if(check.label === "Waived")return {label:"Waived",tone:"paid"};
  if(check.label === "Paid externally")return {label:"Paid externally",tone:"paid"};
  if(/upcoming|\bnot due\b|nothing due yet/i.test(check.label))return {label:"Not due yet",tone:"paid"};
  if(/^(Paid|Paid in full|Paid externally|Up to date|Covered by annual payment)$/i.test(check.label))return {label:"Paid",tone:"paid"};
  if(/waiv|^free$|bill adjusted|nothing due|no payment|paused|billing ended/i.test(check.label))return {label:"No payment due",tone:"paid"};
  if(check.settledPeriod?.kind==="paid")return {label:"Paid",tone:"paid"};
  return {label:"Could not verify",tone:"check"};
}
