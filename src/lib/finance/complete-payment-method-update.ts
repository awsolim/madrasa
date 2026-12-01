import "server-only";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { getStripe, shouldUseStripeConnect } from "@/lib/stripe/server";
import { familyStripeOptions, verifiedFamilySubscription, canUpdateMethod, stripeId } from "./family-payments";
import { recordFinanceAuditEvent } from "./audit";

export async function completePaymentMethodUpdate(session: Stripe.Checkout.Session, db: SupabaseClient<Database>, eventAccount?: string) {
  const localId = session.metadata?.local_subscription_id, operationId = session.metadata?.operation_id;
  if (!localId || !operationId || session.mode !== "setup" || session.status !== "complete") throw new Error("Invalid payment-method update.");
  const pending = await db.from("subscription_payment_method_updates").select("*").eq("subscription_id", localId).maybeSingle();
  if (pending.error) throw pending.error;
  if (!pending.data || pending.data.operation_id !== operationId || pending.data.status === "completed") return;
  if (!pending.data.checkout_session_id) throw new Error("Payment update is not recorded yet. Retry.");
  if (pending.data.checkout_session_id !== session.id) throw new Error("Payment update session mismatch.");
  const rowResult = await db.from("program_subscriptions").select("*").eq("id", localId).single();
  if (rowResult.error) throw rowResult.error;
  const row = rowResult.data;
  if (shouldUseStripeConnect() && row.stripe_account_id !== eventAccount) throw new Error("Billing account mismatch.");
  if (!row.program_id || !row.stripe_customer_id || stripeId(session.customer) !== row.stripe_customer_id) throw new Error("Billing customer mismatch.");
  const stripe = getStripe(), options = familyStripeOptions(row);
  const intentId = stripeId(session.setup_intent);
  if (!intentId) throw new Error("Saved payment method is not ready.");
  const intent = await stripe.setupIntents.retrieve(intentId, {}, options);
  const methodId = stripeId(intent.payment_method);
  if (intent.status !== "succeeded" || stripeId(intent.customer) !== row.stripe_customer_id || !methodId || intent.metadata?.operation_id !== operationId) throw new Error("Payment method could not be verified.");
  const method = await stripe.paymentMethods.retrieve(methodId, {}, options);
  if (stripeId(method.customer) !== row.stripe_customer_id) throw new Error("Payment method belongs to a different customer.");
  const claim = await db.rpc("claim_subscription_payment_method_update", { p_subscription_id: row.id, p_operation_id: operationId, p_session_id: session.id });
  if (claim.error) throw claim.error;
  if (!claim.data) throw new Error("Payment update is already processing. Retry later.");
  const sub = await verifiedFamilySubscription(row);
  if (!canUpdateMethod(sub.status)) throw new Error("Subscription ended before payment update completed.");
  const schedule = stripeId(sub.schedule) ? await stripe.subscriptionSchedules.retrieve(stripeId(sub.schedule)!, {}, options) : null;
  if (schedule && (stripeId(schedule.subscription) !== sub.id || schedule.phases.some(p => p.default_payment_method && stripeId(p.default_payment_method) !== methodId))) throw new Error("The class billing schedule requires staff review before updating this method.");
  const invoices = await stripe.invoices.list({ subscription: sub.id, status: "open", limit: 6 }, options);
  if (invoices.has_more || invoices.data.length > 5) throw new Error("Too many outstanding invoices. Staff review is required.");
  for (const invoice of invoices.data) if (stripeId(invoice.customer) !== row.stripe_customer_id) throw new Error("Invoice customer mismatch.");
  // No invoice.pay, proration, price, schedule phase, or renewal-date changes.
  // Preserve this method through a managed calendar-alignment phase transition.
  if (schedule && schedule.status === "active") await stripe.subscriptionSchedules.update(schedule.id, { default_settings: { default_payment_method: methodId } }, { ...options, idempotencyKey: `method-schedule:${operationId}` });
  await stripe.subscriptions.update(sub.id, { default_payment_method: methodId }, { ...options, idempotencyKey: `method-subscription:${operationId}` });
  for (const invoice of invoices.data) await stripe.invoices.update(invoice.id, { default_payment_method: methodId }, { ...options, timeout: 5000, idempotencyKey: `method-invoice:${operationId}:${invoice.id}` });
  await recordFinanceAuditEvent(db, { programId: row.program_id, studentProfileId: row.student_profile_id, actorProfileId: pending.data.actor_profile_id, eventType: "payment_method_updated", summary: "The payer updated the saved payment method for this subscription.", metadata: { operationId, checkoutSessionId: session.id } });
  const saved = await db.from("subscription_payment_method_updates").update({ status: "completed", completed_at: new Date().toISOString(), lease_until: null }).eq("subscription_id", row.id).eq("operation_id", operationId);
  if (saved.error) throw saved.error;
}
