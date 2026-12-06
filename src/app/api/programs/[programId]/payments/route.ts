import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { ownedFamilySubscriptions, verifiedFamilySubscription, familyStripeOptions, canUpdateMethod, stripeId } from "@/lib/finance/family-payments";
import { getStripe } from "@/lib/stripe/server";
import { checkStripeBilling } from "@/lib/finance/check-stripe-billing";
import { stripeInvoiceUrl } from "@/lib/finance/payment-reminder";
import { getTenantAppUrl } from "@/lib/email/resend";

export const runtime = "nodejs";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };
async function context(request: Request, programId: string) {
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!token) throw new Error("Sign in required.");
  const db = createSupabaseServiceClient();
  const { data: { user }, error } = await db.auth.getUser(token);
  if (error || !user) throw new Error("Sign in required.");
  const rows = await ownedFamilySubscriptions(db, programId, user.id);
  return { db, user, rows };
}
export async function GET(request: Request, { params }: { params: Promise<{ programId: string }> }) {
  try {
    const { programId } = await params;
    const { db, rows } = await context(request, programId);
    const program = await db.from("programs").select("title,schedule_timezone").eq("id", programId).single();
    if (program.error) throw new Error("Class not found.");
    const profileIds = rows.map(r => r.student_profile_id).filter((v): v is string => Boolean(v));
    const students = profileIds.length ? await db.from("profiles").select("id,full_name").in("id", profileIds) : { data: [], error: null };
    if (students.error) throw new Error("Could not load students.");
    const deadline = Date.now() + 25_000;
    const entries: object[] = [];
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(4, rows.length) }, async () => {
      while (cursor < rows.length) {
        const row = rows[cursor++];
        const name = students.data?.find(s => s.id === row.student_profile_id)?.full_name || "Student";
        const registering = row.status?.toLowerCase() === "checkout_started";
        if (!row.stripe_subscription_id) { entries.push({ id: row.id, name, status: registering ? "checkout_started" : row.payment_waived ? "Payment waived" : "No recurring subscription", bills: [], canUpdate: false }); continue; }
        try {
          const sub = await verifiedFamilySubscription(row);
          const check = await checkStripeBilling(getStripe(), sub.id, familyStripeOptions(row), deadline);
          const update = await db.from("subscription_payment_method_updates").select("status,operation_id").eq("subscription_id", row.id).maybeSingle();
          // Legacy rows may retain a prior canceled subscription during a new
          // checkout. Keep its real invoices, but don't call the new attempt ended.
          entries.push({ id: row.id, name, status: registering ? "checkout_started" : sub.status, check, bills: check.bills, canUpdate: !registering && canUpdateMethod(sub.status), updateStatus: update.error ? null : update.data?.status, updateOperation: update.error ? null : update.data?.operation_id });
        } catch { entries.push({ id: row.id, name, status: "Could not check payments", error: true, bills: [], canUpdate: false }); }
      }
    }));
    return Response.json({ entries, title: program.data.title, timeZone: program.data.schedule_timezone || "UTC" }, { headers });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Payments unavailable." }, { status: error instanceof Error && error.message === "Sign in required." ? 401 : 503, headers }); }
}
export async function POST(request: Request, { params }: { params: Promise<{ programId: string }> }) {
  try {
    const { programId } = await params;
    const { db, user, rows } = await context(request, programId);
    const body = await request.json();
    const row = rows.find(r => r.id === body.subscriptionId);
    if (!row || !["pay", "update"].includes(body.action)) return Response.json({ error: "Payment access required." }, { status: 403, headers });
    if (body.action === "update" && row.status?.toLowerCase() === "checkout_started") return Response.json({ error: "Complete registration from your approved application first." }, { status: 409, headers });
    const sub = await verifiedFamilySubscription(row);
    const stripe = getStripe(), options = familyStripeOptions(row);
    if (body.action === "pay") {
      if (typeof body.invoiceId !== "string") throw new Error("Choose an invoice.");
      const invoice = await stripe.invoices.retrieve(body.invoiceId, {}, options);
      if (stripeId(invoice.parent?.subscription_details?.subscription) !== sub.id || stripeId(invoice.customer) !== row.stripe_customer_id) return Response.json({ error: "Invoice access required." }, { status: 403, headers });
      if (invoice.status !== "open" || invoice.amount_remaining <= 0) return Response.json({ error: "This invoice is no longer payable. Refresh payments." }, { status: 409, headers });
      const url = stripeInvoiceUrl(invoice.hosted_invoice_url);
      if (!url) throw new Error("Payment page unavailable. Contact the class director.");
      return Response.json({ url }, { headers });
    }
    if (!canUpdateMethod(sub.status)) return Response.json({ error: "This subscription has ended. Contact the class director." }, { status: 409, headers });
    const program = await db.from("programs").select("mosque_id,title").eq("id", programId).single();
    if (program.error) throw program.error;
    const mosque = await db.from("mosques").select("slug").eq("id", program.data.mosque_id).single();
    if (mosque.error) throw mosque.error;
    const operation = await db.rpc("begin_subscription_payment_method_update", { p_subscription_id: row.id, p_actor_id: user.id });
    if (operation.error) throw new Error("Payment updates are not available yet. Contact the class director.");
    if (!operation.data) return Response.json({ error: "Your previous update is still processing. Refresh shortly." }, { status: 409, headers });
    const returnUrl = getTenantAppUrl(mosque.data.slug, `/portal/classes/${programId}/payments`);
    const metadata = { purpose: "subscription_payment_method_update", local_subscription_id: row.id, operation_id: operation.data };
    const session = await stripe.checkout.sessions.create({ mode: "setup", currency: row.currency, customer: row.stripe_customer_id!,
      metadata, setup_intent_data: { metadata }, client_reference_id: operation.data,
      success_url: `${returnUrl}?method=updated&operation=${operation.data}`, cancel_url: `${returnUrl}?method=cancelled`,
      custom_text: { submit: { message: "Save a payment method for this existing class subscription. This does not pay an outstanding invoice or create another subscription." } },
    }, { ...options, idempotencyKey: `method-update:${operation.data}` });
    const saved = await db.from("subscription_payment_method_updates").update({ checkout_session_id: session.id }).eq("subscription_id", row.id).eq("operation_id", operation.data).select("operation_id").maybeSingle();
    if (saved.error || !saved.data) { await stripe.checkout.sessions.expire(session.id, {}, options); throw new Error("Could not start payment update. Try again."); }
    return Response.json({ url: session.url }, { headers });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Could not open payment page." }, { status: error instanceof Error && error.message === "Sign in required." ? 401 : 503, headers }); }
}
