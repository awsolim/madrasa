import { requireProgramFinanceAccess } from "@/lib/finance/auth";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { logServerError } from "@/lib/monitoring/log-error";

export const runtime = "nodejs";

type PaymentHistoryRequestBody = {
  studentProfileId?: string;
};

export async function POST(request: Request, { params }: { params: Promise<{ programId: string }> }) {
  try {
    const { programId } = await params;
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
    if (!token) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const body = (await request.json()) as PaymentHistoryRequestBody;
    if (!body.studentProfileId) {
      return Response.json({ error: "Missing student." }, { status: 400 });
    }

    const supabase = createSupabaseServiceClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser(token);
    if (userError || !user) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const access = await requireProgramFinanceAccess(supabase, programId, user.id);
    if (!access.ok) {
      return Response.json({ error: access.error }, { status: access.status });
    }

    const [paymentsResult, refundEventsResult] = await Promise.all([
      supabase
        .from("program_payments")
        .select("id, amount_cents, currency, paid_at, receipt_url, stripe_invoice_id")
        .eq("program_id", programId)
        .eq("student_profile_id", body.studentProfileId)
        .order("paid_at", { ascending: false })
        .limit(50),
      supabase
        .from("program_finance_audit_events")
        .select("metadata")
        .eq("program_id", programId)
        .eq("student_profile_id", body.studentProfileId)
        .in("event_type", ["payment_refund_issued", "withdrawal_refund_issued"]),
    ]);
    const { data: payments, error: paymentsError } = paymentsResult;
    const { data: refundEvents, error: refundEventsError } = refundEventsResult;
    if (paymentsError) throw paymentsError;
    if (refundEventsError) throw refundEventsError;
    const refundedByPayment = new Map<string, number>();
    for (const event of refundEvents ?? []) {
      const metadata = event.metadata && typeof event.metadata === "object" && !Array.isArray(event.metadata) ? event.metadata : {};
      const paymentId = typeof metadata.programPaymentId === "string" ? metadata.programPaymentId : null;
      const amount = typeof metadata.amountCents === "number" ? metadata.amountCents : 0;
      if (paymentId && amount > 0) refundedByPayment.set(paymentId, (refundedByPayment.get(paymentId) ?? 0) + amount);
    }

    return Response.json({
      charges: (payments ?? []).map((payment) => ({
        id: payment.id,
        stripeInvoiceId: payment.stripe_invoice_id,
        amountCents: payment.amount_cents,
        currency: payment.currency,
        createdAt: payment.paid_at,
        receiptUrl: payment.receipt_url,
        refundedAmountCents: refundedByPayment.get(payment.id) ?? 0,
        taxReceiptStatus: "not_applicable",
        taxReceiptEligibleAmountCents: null,
        taxReceiptNumber: null,
      })),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not load payment history.";
    await logServerError(createSupabaseServiceClient(), {
      source: "programs.finance.payment-history",
      message,
      context: { ...(await params) },
    });
    return Response.json({ error: "Payment history could not be loaded. Please try again." }, { status: 500 });
  }
}
