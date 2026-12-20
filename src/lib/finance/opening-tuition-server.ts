import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";
import type { Database, Json } from "@/lib/supabase/types";
import { getStripe, shouldUseStripeConnect } from "@/lib/stripe/server";
import { billingMonth } from "./billing-month";
import { monthOffset, openingTuitionPlan, openingTuitionMetadata, parseOpeningTuition, openingTuitionAgreement } from "./opening-tuition";
import { monthlyBillingEndDate } from "@/lib/stripe/billing-anchor";
type DB = SupabaseClient<Database>;
type Terms = Database["public"]["Tables"]["program_payment_terms"]["Row"];
type Program = Database["public"]["Tables"]["programs"]["Row"];
export type OpeningCheckoutQuote = ReturnType<typeof openingTuitionPlan> & {
  id: string; fingerprint: string; origin: string; productId: string; title: string; renewalAt: number; metadata: string; monthlyCents: number; useTrial: boolean;
};

/** Migration intake must not collect fees already represented by Madrasa bills. */
export async function assertOpeningTuitionIntake(db: DB, programId: string, studentId: string, terms?: import("@/lib/programs/re-enrollment-server").ReturnTerms) {
  if (terms?.returning_enrollment_id) {
    const { assertReturnBilling } = await import("@/lib/programs/re-enrollment-server");
    await assertReturnBilling(db, programId, studentId, terms.returning_enrollment_id, terms.id);
    return;
  }
  const [payments, history, subscriptions, adjustments] = await Promise.all([
    db.from("program_payments").select("id").eq("program_id", programId).eq("student_profile_id", studentId).limit(1),
    db.from("program_payment_terms").select("id").eq("program_id", programId).eq("student_profile_id", studentId).not("stripe_subscription_id", "is", null).limit(1),
    db.from("program_subscriptions").select("id").eq("program_id", programId).eq("student_profile_id", studentId).not("stripe_subscription_id", "is", null).limit(1),
    db.from("program_cycle_adjustments").select("id").eq("program_id", programId).eq("student_profile_id", studentId).eq("target", "opening").in("status", ["processing", "scheduled", "review"]).limit(1),
  ]);
  if (payments.error || history.error || subscriptions.error || adjustments.error) throw new Error("Could not verify previous billing. Please try again.");
  if (payments.data.length || history.data.length || subscriptions.data.length) throw new Error("This student has previous Madrasa billing. Review those payments before setting opening tuition.");
  if (adjustments.data.length) throw new Error("An opening-month payment adjustment already exists. Review it before approving exact monthly tuition.");
}

export async function expireApprovalCheckout(db: DB, requestId: string) {
  const rows = await db.from("program_payment_terms").select("stripe_checkout_session_id,mosque_id,opening_checkout_quote").eq("enrollment_request_id", requestId).not("status", "in", "(superseded,cancelled,ended)");
  if (rows.error) throw rows.error;
  for (const row of rows.data) {
    if (!row.stripe_checkout_session_id) {
      const quote = row.opening_checkout_quote as unknown as OpeningCheckoutQuote | null;
      if (quote && quote.expiresAt > Date.now() / 1000) throw new Error("Checkout is still being prepared. Try again after it finishes.");
      continue;
    }
    const mosque = await db.from("mosques").select("stripe_account_id").eq("id", row.mosque_id).single();
    if (mosque.error) throw mosque.error;
    const options = shouldUseStripeConnect() && mosque.data.stripe_account_id ? { stripeAccount: mosque.data.stripe_account_id } : undefined;
    const session = await getStripe().checkout.sessions.retrieve(row.stripe_checkout_session_id, {}, options);
    if (session.status === "complete") throw new Error("Checkout has completed. Wait for payment confirmation before changing approval.");
    if (session.status === "open") await getStripe().checkout.sessions.expire(session.id, {}, options);
  }
  return (rows.data.find(row => row.opening_checkout_quote)?.opening_checkout_quote as unknown as OpeningCheckoutQuote | undefined)?.id ?? null;
}

export async function prepareOpeningCheckout(db: DB, terms: Terms, program: Program, origin: string, options: Stripe.RequestOptions | undefined, expected?: { month?: string; totalCents?: number; agreementKey?: string }) {
  const policy = parseOpeningTuition(terms.opening_tuition);
  if (!policy) return null;
  await assertOpeningTuitionIntake(db, program.id, terms.student_profile_id, terms);
  const timeZone = terms.monthly_billing_timezone || program.schedule_timezone || "UTC";
  const now = new Date(), plan = openingTuitionPlan(policy, terms.amount_cents!, timeZone, now, terms.billing_months);
  if (expected && (expected.month !== plan.currentMonth || expected.totalCents !== plan.totalCents || expected.agreementKey !== openingTuitionAgreement(policy, terms.amount_cents!, timeZone, terms.billing_months, terms.id))) throw Object.assign(new Error("Tuition changed. Review the updated amount before continuing."), { code: "TUITION_CHANGED" });
  const fingerprint = createHash("sha256").update(JSON.stringify([terms.id, policy, terms.amount_cents, plan.currentMonth, origin, program.stripe_product_id])).digest("hex");
  const oldQuote = terms.opening_checkout_quote as unknown as OpeningCheckoutQuote | null;
  let existingUrl: string | null = null;
  let replaceExisting = false;
  if (terms.stripe_checkout_session_id) {
    const session = await getStripe().checkout.sessions.retrieve(terms.stripe_checkout_session_id, {}, options);
    if (session.status === "complete") throw new Error("Your checkout is being confirmed. Refresh registration shortly.");
    replaceExisting = session.status === "expired";
    if (session.status === "open" && oldQuote?.fingerprint === fingerprint && oldQuote.expiresAt > now.getTime() / 1000 + 1800) existingUrl = session.url;
    else if (session.status === "open") await getStripe().checkout.sessions.expire(session.id, {}, options);
  }
  if (existingUrl && oldQuote) return { quote: oldQuote, existingUrl };
  // A fixed program still ends after its approved total month count, including
  // catch-up months. Catch-up never adds extra future subscription renewals.
  const renewalAt = monthlyBillingEndDate(Date.parse(`${plan.currentMonth}-01T12:00:00Z`) / 1000, 1, timeZone);
  const proposed: OpeningCheckoutQuote = { ...plan, id: randomUUID(), fingerprint, origin, productId: program.stripe_product_id!, title: program.title, renewalAt, useTrial: renewalAt > plan.expiresAt + 48 * 3600 + 60,
    metadata: openingTuitionMetadata(policy, terms.amount_cents!, timeZone, billingMonth(now, timeZone)), monthlyCents: terms.amount_cents! };
  const claimed = await db.rpc("claim_opening_checkout", { p_terms_id: terms.id, p_previous_quote_id: oldQuote?.id ?? null, p_quote: proposed as unknown as Json, p_replace_existing: replaceExisting });
  if (claimed.error || !claimed.data) throw new Error(claimed.error?.message || "Could not prepare opening tuition.");
  return { quote: claimed.data as unknown as OpeningCheckoutQuote, existingUrl: null };
}

export function openingTuitionLineItems(quote: OpeningCheckoutQuote): Stripe.Checkout.SessionCreateParams.LineItem[] {
  return quote.months.filter(m => m.settlement === "due").map(month => ({ quantity: 1, price_data: {
    currency: "cad", unit_amount: month.amountCents,
    product_data: { name: `${quote.title} · ${new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${month.month}-15T12:00:00Z`))}` },
  } }));
}

export function openingIntegrationIdentifier(quote: OpeningCheckoutQuote) {
  const suffix = createHash("sha256").update(quote.id).digest("hex").slice(0, 8).split("").map(char=>String.fromCharCode(97+parseInt(char,16))).join("");
  return `madrasa_tuition_${suffix}`;
}

export function verifyOpeningCheckout(terms: Terms | null, session: Stripe.Checkout.Session) {
  if (!terms?.opening_tuition) return;
  const quote = terms.opening_checkout_quote as unknown as OpeningCheckoutQuote | null;
  if (!quote || quote.id !== session.metadata?.opening_quote_id || quote.metadata !== session.metadata?.opening_tuition
    || terms.stripe_checkout_session_id !== session.id || session.amount_total !== quote.totalCents) {
    throw new Error("Opening tuition could not be verified. Contact the class director before trying another payment.");
  }
}

export function openingTuitionFixedEnd(terms: Terms) {
  const policy = parseOpeningTuition(terms.opening_tuition);
  if (!policy || !terms.billing_months) return null;
  const month = monthOffset(policy.month, terms.billing_months);
  return monthlyBillingEndDate(Date.parse(`${month}-01T12:00:00Z`) / 1000, 0, terms.monthly_billing_timezone);
}
