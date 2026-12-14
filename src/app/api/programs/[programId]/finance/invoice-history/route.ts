import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { requireProgramFinanceAccess } from "@/lib/finance/auth";
import { loadPaymentStanding } from "@/lib/finance/payment-standing";
import { readCycleAdjustments } from "@/lib/finance/cycle-adjustment-server";
import { paymentHistoryBill, paymentHistoryDetails } from "@/lib/finance/payment-history-server";

export const runtime = "nodejs";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v);
export async function POST(request: Request, { params }: { params: Promise<{ programId: string }> }) {
  try {
    const db = createSupabaseServiceClient();
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
    if (!token) return Response.json({ error: "Sign in required." }, { status: 401, headers });
    const { data: { user }, error } = await db.auth.getUser(token);
    if (error || !user) return Response.json({ error: "Sign in required." }, { status: 401, headers });
    const { programId } = await params;
    const access = await requireProgramFinanceAccess(db, programId, user.id);
    if (!access.ok) return Response.json({ error: access.error }, { status: access.status, headers });
    const body = await request.json();
    if (!uuid(body.studentProfileId)) return Response.json({ error: "Choose a student." }, { status: 400, headers });
    const loaded = await loadPaymentStanding(db, programId, body.studentProfileId, undefined, false);
    const [adjustments, logs, events] = await Promise.all([
      readCycleAdjustments(db, programId, body.studentProfileId),
      db.from("invoice_payment_reminders").select("invoice_id,sent_at").eq("program_id", programId).eq("student_profile_id", body.studentProfileId),
      db.from("program_finance_audit_events").select("id,metadata,event_type").eq("program_id", programId).eq("student_profile_id", body.studentProfileId).in("event_type", ["payment_refund_issued", "withdrawal_refund_issued", "payment_failed", "invoice_paid"]).order("created_at", { ascending: false }).limit(1000),
    ]);
    if (logs.error || events.error) throw new Error("Payment details could not be verified.");
    const refunds = new Map<string, number>();
    for (const event of events.data) {
      const m = event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata) ? event.metadata : {};
      if (event.event_type.endsWith("refund_issued") && typeof m.stripeInvoiceId === "string" && typeof m.amountCents === "number") refunds.set(m.stripeInvoiceId, (refunds.get(m.stripeInvoiceId) || 0) + m.amountCents);
    }
    const bills = [...loaded.invoices.values()].map(invoice => paymentHistoryBill(invoice, adjustments, refunds.get(invoice.id) || 0, logs.data.find(l => l.invoice_id === invoice.id)?.sent_at || null)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (body.invoiceId) {
      // Never retrieve an arbitrary browser-supplied invoice. Membership must
      // first be proven through this student's stored class subscriptions.
      const invoice = loaded.invoices.get(body.invoiceId), bill = bills.find(b => b.id === body.invoiceId);
      if (!invoice || !bill || !loaded.stripe) return Response.json({ error: "This bill was not found in this student’s class history." }, { status: 404, headers });
      const detail = await paymentHistoryDetails(loaded.stripe, invoice, bill, loaded.options);
      // New signed webhooks preserve the failure timestamp even when Stripe
      // supplies no Charge (for example, authentication is still required).
      for (const event of events.data.filter(e => e.event_type === "payment_failed")) {
        const m = event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata) ? event.metadata : {};
        if (m.stripeInvoiceId !== invoice.id || typeof m.failedAt !== "string" || !Number.isFinite(Date.parse(m.failedAt))) continue;
        if (!detail.attempts.some(a => a.status === "failed" && Math.abs(Date.parse(a.at) - Date.parse(m.failedAt as string)) < 60_000)) detail.attempts.push({ id: `event:${event.id}`, at: m.failedAt, status: "failed", reason: null });
      }
      detail.attempts.sort((a, b) => b.at.localeCompare(a.at));
      return Response.json(detail, { headers });
    }
    const focusEvent = uuid(body.financeEventId) ? events.data.find(e => e.id === body.financeEventId) : null;
    const metadata = focusEvent?.metadata;
    const focusInvoiceId = metadata && typeof metadata === "object" && !Array.isArray(metadata) && typeof metadata.stripeInvoiceId === "string" ? metadata.stripeInvoiceId : null;
    return Response.json({ bills, complete: loaded.check?.group !== "review" && !loaded.check?.explanation.includes("could not be fully checked"), focusInvoiceId }, { headers });
  } catch {
    return Response.json({ error: "Could not verify payment history. Try again." }, { status: 503, headers });
  }
}
