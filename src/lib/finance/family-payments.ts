import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { getStripe, shouldUseStripeConnect } from "@/lib/stripe/server";

export type FamilySubscription = Database["public"]["Tables"]["program_subscriptions"]["Row"];
export const stripeId = (value: string | { id: string } | null | undefined) => typeof value === "string" ? value : value?.id ?? null;
export const canUpdateMethod = (status: string) => ["active", "trialing", "past_due", "unpaid"].includes(status);

export async function ownedFamilySubscriptions(db: SupabaseClient<Database>, programId: string, userId: string) {
  const result = await db.from("program_subscriptions").select("*").eq("program_id", programId)
    .or(`parent_profile_id.eq.${userId},student_profile_id.eq.${userId}`).limit(51);
  if (result.error || result.data.length > 50) throw new Error("Could not load family payments.");
  const owned: FamilySubscription[] = [];
  for (const row of result.data) {
    if (row.parent_profile_id) {
      if (row.parent_profile_id !== userId || !row.mosque_id || !row.student_profile_id) continue;
      const link = await db.from("parent_child_links").select("child_profile_id").eq("mosque_id", row.mosque_id).eq("parent_profile_id", userId).eq("child_profile_id", row.student_profile_id).maybeSingle();
      if (link.error) throw new Error("Could not verify family access.");
      if (!link.data) continue;
    } else if (row.student_profile_id !== userId) continue;
    owned.push(row);
  }
  return owned;
}

export function familyStripeOptions(row: FamilySubscription) {
  if (shouldUseStripeConnect() && !row.stripe_account_id) throw new Error("Billing account unavailable.");
  return { ...(shouldUseStripeConnect() ? { stripeAccount: row.stripe_account_id! } : {}), timeout: 8000, maxNetworkRetries: 0 };
}
export async function verifiedFamilySubscription(row: FamilySubscription) {
  if (!row.stripe_subscription_id || !row.stripe_customer_id) throw new Error("Subscription details need staff review.");
  const sub = await getStripe().subscriptions.retrieve(row.stripe_subscription_id, {}, familyStripeOptions(row));
  if (stripeId(sub.customer) !== row.stripe_customer_id) throw new Error("Billing customer does not match.");
  return sub;
}
