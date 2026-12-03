export type BillingView = "simple" | "detailed";
export const billingViewKey = (userId: string) => `madrasa:billing-view:${userId}`;
export function readBillingView(userId: string | undefined, storage?: Pick<Storage, "getItem">): BillingView {
  if (!userId || !storage) return "simple";
  try { return storage.getItem(billingViewKey(userId)) === "detailed" ? "detailed" : "simple"; }
  catch { return "simple"; }
}
export function saveBillingView(userId: string | undefined, view: BillingView, storage?: Pick<Storage, "setItem">) {
  if (!userId || !storage) return false;
  try { storage.setItem(billingViewKey(userId), view); return true; }
  catch { return false; }
}
