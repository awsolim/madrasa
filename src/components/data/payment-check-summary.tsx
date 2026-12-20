"use client";

import type { PaymentStanding } from "@/lib/finance/payment-reminder";
import { paymentPeriod } from "@/lib/finance/payment-reminder";

export function PaymentCheckSummary({ standing, loading, error, timeZone, onRefresh, compact = false }: {
  standing: PaymentStanding | null;
  loading: boolean;
  error: string | null;
  timeZone: string;
  onRefresh: () => void;
  compact?: boolean;
}) {
  const stamp = (value: string) => new Date(value).toLocaleString("en-CA", { timeZone, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const money = (amount: number, currency: string) => new Intl.NumberFormat("en-CA", { style: "currency", currency: currency.toUpperCase() }).format(amount / 100);
  const bills = standing?.check.bills ?? [];
  return <section className="space-y-2 text-sm text-[#52616A]">
    <div className="flex items-center justify-between"><h3 className="font-semibold text-[#26323A]">Payment check</h3><button type="button" disabled={loading} onClick={onRefresh} aria-label="Refresh payments and history" className="press-feedback min-h-10 rounded-md px-2 font-medium text-[#17624F] underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-[#17624F] disabled:opacity-40">Refresh</button></div>
    {loading ? <div role="status" className="flex items-center gap-2"><svg viewBox="0 0 24 24" className="h-4 w-4 animate-spin text-[#17624F]" fill="none" aria-hidden><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" opacity=".2" /><path d="M12 3a9 9 0 0 1 9 9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg><span>Checking payments…</span></div> : error ? <p role="alert" className="text-[#845A1E]">Couldn’t check payments. Try refreshing.</p> : standing ? <>
      {compact && bills.length ? <p className="font-medium text-[#B42318]">{bills.length} unpaid bill{bills.length === 1 ? "" : "s"} · details below</p> : bills.length ? <div className="divide-y divide-[#E3E8E6]">{bills.map(bill => <div key={bill.id} className="py-2 first:pt-0 last:pb-0">
        <p className="font-semibold text-[#B42318]">{money(bill.amountCents, bill.currency)} unpaid</p>
        <p className="mt-0.5 text-xs leading-5">{paymentPeriod(bill.periodStart, bill.periodEnd, timeZone)}<br />Due {stamp(bill.dueAt)}</p>
      </div>)}</div> : <p>{standing.check.group === "current" ? "No overdue payments." : "Payment needs review."}</p>}
      {!compact && bills.length ? <p className="text-xs">Ask the payer to resolve the payment. Send a reminder from Actions.</p> : null}
      {standing.adjustments?.map((adjustment,index) => <p key={index} className={adjustment.status === "scheduled" ? "text-[#17624F]" : "text-[#845A1E]"}>{new Date(`${adjustment.month}-15T12:00:00Z`).toLocaleDateString("en-CA", { timeZone, month: "long", year: "numeric" })}: {adjustment.status === "scheduled" ? "one-payment waiver scheduled" : "payment adjustment needs confirmation"}.</p>)}
      {!compact ? <details className="pt-1">
        <summary className="w-fit cursor-pointer py-1 text-xs font-medium text-[#52616A] underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-[#17624F]">Details</summary>
        <div className="mt-2 space-y-3 text-xs leading-5">
          <p>{standing.check.explanation}</p>
          {standing.invoices.map(invoice => <div key={invoice.id}>
            {standing.invoices.length > 1 ? <p className="font-medium">{(() => { const bill = bills.find(b => b.id === invoice.id); return bill ? paymentPeriod(bill.periodStart, bill.periodEnd, timeZone) : "Invoice"; })()}</p> : null}
            {invoice.failure ? <p>Stripe: {invoice.failure}</p> : null}
            <p>{invoice.nextRetryAt ? `Next automatic attempt: ${stamp(invoice.nextRetryAt)}` : "No automatic retry date available."}</p>
          </div>)}
          {standing.lastPaid ? <div><p className="font-semibold text-[#26323A]">Last paid: {money(standing.lastPaid.amountCents, standing.lastPaid.currency)}</p><p>{stamp(standing.lastPaid.at)}</p><p>Covered {paymentPeriod(standing.lastPaid.periodStart, standing.lastPaid.periodEnd, timeZone)}</p></div> : null}
          <p className="text-[#657178]">Checked {stamp(standing.check.checkedAt)}</p>
        </div>
      </details> : null}
    </> : <p>No linked Stripe subscription.</p>}
  </section>;
}
