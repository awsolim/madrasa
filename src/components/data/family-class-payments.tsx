"use client";
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { loadCachedSession } from "@/lib/client-cache";
import { paymentPeriod } from "@/lib/finance/payment-reminder";
import type { BillingCheck } from "@/lib/finance/billing-check";

type Entry = { id: string; name: string; status: string; error?: boolean; canUpdate: boolean; updateStatus?: string | null; updateOperation?: string | null; check?: BillingCheck; bills: BillingCheck["bills"] };
async function requestPayments<T>(programId: string, body?: object): Promise<T> {
  const session = await loadCachedSession();
  if (!session) throw new Error("Please sign in to view your payments.");
  const response = await fetch(`/api/programs/${programId}/payments`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${session.access_token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not load payments.");
  return result;
}
export function FamilyClassPayments({ programId }: { programId: string }) {
  const query = useSearchParams();
  const [data, setData] = useState<{ entries: Entry[]; title: string; timeZone: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void requestPayments<NonNullable<typeof data>>(programId).then(result => { if (!cancelled) { setData(result); setError(null); } }).catch(error => { if (!cancelled) setError(error.message); });
    return () => { cancelled = true; };
  }, [programId, version]);
  async function open(entry: Entry, action: "pay" | "update", invoiceId?: string) {
    if (busy) return;
    setBusy(`${entry.id}:${invoiceId || action}`); setError(null);
    try {
      const result = await requestPayments<{ url: string }>(programId, { subscriptionId: entry.id, action, invoiceId });
      const url = new URL(result.url);
      if (url.protocol !== "https:" || !["checkout.stripe.com", "invoice.stripe.com"].includes(url.hostname)) throw new Error("Payment page could not be verified.");
      window.location.assign(url.href);
    } catch (error) { setError(error instanceof Error ? error.message : "Could not open Stripe."); setBusy(null); }
  }
  const updated = query.get("method") === "updated";
  const returnedEntry = data?.entries.find(entry => entry.updateOperation === query.get("operation"));
  return <div className="mx-auto max-w-2xl space-y-4 p-4 text-[#26323A]">
    <div className="flex items-center justify-between gap-4"><h2 className="text-lg font-semibold">{data?.title || "Class payments"}</h2><button type="button" onClick={() => setVersion(v => v + 1)} className="press-feedback min-h-11 px-2 text-sm font-medium text-[#17624F] underline underline-offset-2">Refresh</button></div>
    {error ? <p role="alert" className="text-sm text-[#B42318]">{error}</p> : null}
    {updated && data ? <p role="status" className="text-sm text-[#52616A]">{returnedEntry?.updateStatus === "pending" || returnedEntry?.updateStatus === "processing" ? "Your saved payment method is still being updated. Refresh shortly to confirm." : returnedEntry?.updateStatus === "completed" ? `${returnedEntry.name}’s saved payment method was updated. Any unpaid invoice below still needs to be settled.` : "Could not confirm the payment-method update yet. Refresh or contact the class director."}</p> : null}
    {!data && !error ? <div role="status" className="flex justify-center py-8"><span className="h-6 w-6 animate-spin rounded-full border-2 border-[#DCE3DF] border-t-[#17624F]" /><span className="sr-only">Checking payments…</span></div> : null}
    <div className="divide-y divide-[#DCE3DF]">{data?.entries.map(entry => <section key={entry.id} className="space-y-3 py-5 first:pt-0">
      <div><h3 className="font-semibold">{entry.name}</h3><p className="mt-1 text-sm text-[#657178]">{entry.error ? "Payment details unavailable. Try refreshing." : `Subscription: ${({ checkout_started: "Registration incomplete", active: "Active", trialing: "Active", past_due: "Payment overdue", unpaid: "Unpaid", canceled: "Ended", paused: "Paused" } as Record<string, string>)[entry.status] || entry.status}`}</p></div>
      {entry.bills.map(bill => <div key={bill.id} className="space-y-1 border-l-2 border-[#B42318] pl-3"><p className="text-sm font-semibold text-[#B42318]">{new Intl.NumberFormat("en-CA", { style: "currency", currency: bill.currency.toUpperCase() }).format(bill.amountCents / 100)} unpaid</p><p className="text-xs text-[#657178]">{paymentPeriod(bill.periodStart, bill.periodEnd, data.timeZone)}</p><button type="button" disabled={Boolean(busy)} onClick={() => void open(entry, "pay", bill.id)} className="press-feedback mt-2 min-h-11 rounded-lg bg-[#17624F] px-4 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50">{busy === `${entry.id}:${bill.id}` ? "Opening…" : "Pay outstanding balance"}</button></div>)}
      {!entry.error && !entry.bills.length && entry.check ? <p className="text-sm text-[#52616A]">{entry.check.group === "current" ? entry.check.nextPaymentAt ? `Nothing overdue. Next payment: ${new Date(entry.check.nextPaymentAt).toLocaleDateString("en-CA", { timeZone: data.timeZone, month: "short", day: "numeric", year: "numeric" })}.` : "No overdue payments." : "Payment needs review. Contact the class director."}</p> : null}
      {entry.canUpdate ? <div><button type="button" disabled={Boolean(busy)} onClick={() => void open(entry, "update")} className="press-feedback min-h-11 py-2 text-sm font-semibold text-[#17624F] underline underline-offset-2 focus-visible:outline-2 disabled:opacity-50">{busy === `${entry.id}:update` ? "Opening…" : "Update payment method"}</button><p className="text-xs leading-5 text-[#657178]">For this student’s existing subscription. This updates the saved method; it does not pay an overdue balance.</p></div> : null}
    </section>)}</div>
    {data && !data.entries.length ? <p className="text-sm text-[#657178]">No payment records for your account in this class.</p> : null}
  </div>;
}
