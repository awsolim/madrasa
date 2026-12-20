import "server-only";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";

/** Returning students reuse a roster row. Earlier invoices still belong to
 * their retained agreement and must not update the new subscription. */
export async function invoiceEnrollment(db: SupabaseClient<Database>, invoice: Stripe.Invoice, subscriptionId: string) {
  const current = await db.from("program_subscriptions").select("*").eq("stripe_subscription_id", subscriptionId).maybeSingle();
  if (current.error) throw current.error;
  if (current.data) {
    // A schedule change keeps the same Stripe subscription. An older invoice
    // retains the agreement ID captured when that invoice was created.
    const invoiceTermsId=invoice.parent?.subscription_details?.metadata?.payment_terms_id;
    if(invoiceTermsId&&current.data.payment_terms_id&&invoiceTermsId!==current.data.payment_terms_id){
      if(!current.data.program_id||!current.data.student_profile_id)throw new Error("The invoice enrollment could not be verified.");
      const old=await db.from("program_payment_terms").select("*").eq("id",invoiceTermsId).eq("stripe_subscription_id",subscriptionId).eq("program_id",current.data.program_id).eq("student_profile_id",current.data.student_profile_id).maybeSingle();
      if(old.error)throw old.error;
      if(!old.data)throw new Error("The invoice agreement could not be verified.");
      return {row:{...current.data,payment_terms_id:old.data.id,parent_profile_id:old.data.parent_profile_id},historical:true};
    }
    return { row: current.data, historical: ["canceled", "cancelled", "ended", "incomplete_expired"].includes(current.data.status) };
  }
  const terms = await db.from("program_payment_terms").select("*").eq("stripe_subscription_id", subscriptionId).in("status", ["ended", "cancelled", "superseded"]).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (terms.error) throw terms.error;
  const t = terms.data;
  if (!t) return null;
  const metadata = invoice.parent?.subscription_details?.metadata;
  const customer = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
  if (metadata?.program_id !== t.program_id || metadata.student_profile_id !== t.student_profile_id || (t.stripe_customer_id && t.stripe_customer_id !== customer)) throw new Error("Historical invoice ownership needs review.");
  const roster = await db.from("program_subscriptions").select("*").eq("program_id", t.program_id).eq("student_profile_id", t.student_profile_id).maybeSingle();
  if (roster.error) throw roster.error;
  if (!roster.data) return null;
  return { row: { ...roster.data, payment_terms_id: t.id, parent_profile_id: t.parent_profile_id }, historical: true };
}
