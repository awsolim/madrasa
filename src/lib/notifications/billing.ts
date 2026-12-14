import type { Database } from "@/lib/supabase/types";
export type BillingNotification = Pick<Database["public"]["Tables"]["program_finance_audit_events"]["Row"], "id" | "program_id" | "student_profile_id" | "summary" | "created_at" | "metadata" | "event_type">;

/** A retry updates one bill's notification; a later receipt resolves it. */
export function currentBillingFailures(events: BillingNotification[]) {
  const keys = new Set<string>();
  return [...events].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id)).filter(event => {
    const metadata = event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata) ? event.metadata : {};
    if (!event.student_profile_id || typeof metadata.stripeInvoiceId !== "string") return false;
    const key = `${event.program_id}:${metadata.stripeInvoiceId}`;
    if (keys.has(key)) return false;
    keys.add(key);
    return event.event_type === "payment_failed";
  });
}
