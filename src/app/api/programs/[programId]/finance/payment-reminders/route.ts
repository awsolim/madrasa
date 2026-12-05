import { requireProgramFinanceAccess } from "@/lib/finance/auth";
import { previewStudentReminders } from "@/lib/finance/payment-standing";
import { deliverPaymentReminder } from "@/lib/finance/deliver-payment-reminder";
import { billingMonth, validBillingMonth } from "@/lib/finance/billing-month";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { escapeHtml, renderEmailShell, sendEmail, notificationPreferenceInstructionsHtml, notificationPreferenceInstructionsText } from "@/lib/email/resend";
import { recordFinanceAuditEvent } from "@/lib/finance/audit";
import { getStripe, shouldUseStripeConnect } from "@/lib/stripe/server";
import { previewEnrollmentReminders, sendEnrollmentReminder } from "@/lib/finance/enrollment-reminder";

export const runtime = "nodejs";
export const maxDuration = 60;
export async function POST(request: Request, { params }: { params: Promise<{ programId: string }> }) {
  const headers = { "Cache-Control": "private, no-store" };
  const reply = (body: object, status = 200) => Response.json(body, { status, headers });
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!token) return reply({ error: "Sign in required." }, 401);
  try {
    const db = createSupabaseServiceClient();
    const { data: { user }, error } = await db.auth.getUser(token);
    if (error || !user) return reply({ error: "Sign in required." }, 401);
    const { programId } = await params;
    const access = await requireProgramFinanceAccess(db, programId, user.id);
    if (!access.ok) return reply({ error: access.error }, access.status);
    const body = await request.json();
    const requestIds = body?.requestIds ?? [];
    if (!body || !["preview", "send"].includes(body.action) || !Array.isArray(body.studentIds) || !Array.isArray(requestIds) || body.studentIds.length + requestIds.length < 1 || body.studentIds.length + requestIds.length > 20 || [...body.studentIds,...requestIds].some((id: unknown) => typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) || (body.month !== undefined && !validBillingMonth(body.month))) return reply({ error: "Choose up to 20 students/applications and a valid billing month." }, 400);
    if (body.action === "send" && (!Array.isArray(body.confirmed) || body.confirmed.length > 40 || body.confirmed.some((v: { invoiceId?: unknown; fingerprint?: unknown }) => !v || typeof v.invoiceId !== "string" || typeof v.fingerprint !== "string"))) return reply({ error: "Review the reminders before sending." }, 400);
    const programResult = await db.from("programs").select("id, title, mosque_id, schedule_timezone").eq("id", programId).single();
    if (programResult.error) throw new Error("Class unavailable.");
    const program = programResult.data;
    if (body.month && body.month > billingMonth(Date.now(), program.schedule_timezone || "UTC")) return reply({ error: "Choose this month or an earlier month." }, 400);
    const studentIds = [...new Set(body.studentIds as string[])];
    const entries: Awaited<ReturnType<typeof previewStudentReminders>> = [];
    const warnings: string[] = [];
    let cursor = 0;
    const deadline = Date.now() + 30_000;
    if (requestIds.length) {
      if (body.month && body.month !== billingMonth(Date.now(),program.schedule_timezone || "UTC")) return reply({error:"Enrollment reminders are available for the current month only."},400);
      try { entries.push(...await previewEnrollmentReminders(db,program,requestIds,undefined,deadline)); }
      catch(error){warnings.push(error instanceof Error?error.message:"Enrollment reminders could not be checked.");}
    }
    await Promise.all(Array.from({ length: Math.min(4, studentIds.length) }, async () => {
      while (cursor < studentIds.length) {
        const student = studentIds[cursor++];
        try { entries.push(...await previewStudentReminders(db, program, student, body.month, deadline)); }
        catch (error) { warnings.push(error instanceof Error ? error.message : "A student's invoices could not be verified."); }
      }
    }));
    entries.sort((a, b) => a.preview.studentName.localeCompare(b.preview.studentName) || a.preview.invoiceId.localeCompare(b.preview.invoiceId));
    if (entries.length > 40) return reply({ error: "Too many unpaid invoices for one batch. Select fewer students." }, 422);
    if (body.action === "preview") return reply({ entries: entries.map(e => e.preview), warnings: [...new Set(warnings)] });
    // Refuse the entire send if any still-unpaid preview changed, so the staff
    // member always approves exactly the recipients and amounts being sent.
    const confirmed = new Map<string, string>(body.confirmed.map((e: { invoiceId: string; fingerprint: string }) => [e.invoiceId, e.fingerprint]));
    if (entries.some(e => confirmed.has(e.preview.invoiceId) && confirmed.get(e.preview.invoiceId) !== e.preview.fingerprint)) return reply({ error: "Payment or recipient details changed. Close and review a fresh preview." }, 409);
    if (!process.env.RESEND_API_KEY || !process.env.RESEND_FROM_EMAIL) return reply({ error: "Email delivery is not configured. No reminders were sent." }, 503);
    const results: string[] = [];
    const outcomes: Array<{ invoiceId: string; status: string }> = [];
    const queue = entries.filter(e => confirmed.has(e.preview.invoiceId));
    let sendCursor = 0;
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (sendCursor < queue.length) {
      const entry = queue[sendCursor++];
      const p = entry.preview;
      if (Date.now() > deadline + 15_000) { results.push("skipped"); outcomes.push({ invoiceId: p.invoiceId, status: "skipped" }); warnings.push("Some reminders were skipped because the request took too long."); continue; }
      if (p.kind === "enrollment") {
        const result=await sendEnrollmentReminder(db,program,p,user.id,confirmed.get(p.invoiceId)!);
        results.push(result);outcomes.push({invoiceId:p.invoiceId,status:result});continue;
      }
      const result = await deliverPaymentReminder(p, confirmed.get(p.invoiceId)!, {
        claim: async () => {
          const claim = await db.rpc("claim_invoice_payment_reminder", { p_program_id: programId, p_invoice_id: p.invoiceId, p_student_id: p.studentId, p_recipient_id: p.recipientId!, p_actor_id: user.id });
          if (claim.error) throw new Error("Reminder could not be reserved. No email sent for this invoice.");
          return claim.data;
        },
        stillUnpaid: async () => {
          const sub = await db.from("program_subscriptions").select("stripe_account_id").eq("program_id", programId).eq("student_profile_id", p.studentId).limit(1).maybeSingle();
          if (sub.error || (shouldUseStripeConnect() && !sub.data?.stripe_account_id)) throw new Error("Could not verify billing account.");
          const invoice = await getStripe().invoices.retrieve(p.invoiceId, {}, { ...(shouldUseStripeConnect() ? { stripeAccount: sub.data!.stripe_account_id! } : {}), timeout: 8000, maxNetworkRetries: 0 });
          if (invoice.status !== "open" || invoice.amount_remaining !== p.amountCents) return false;
          const payments = await getStripe().invoicePayments.list({ invoice: p.invoiceId, limit: 100, expand: ["data.payment.payment_intent"] }, { ...(shouldUseStripeConnect() ? { stripeAccount: sub.data!.stripe_account_id! } : {}), timeout: 5000, maxNetworkRetries: 0 });
          return !payments.has_more && !payments.data.some(p => { const intent = p.payment.payment_intent; return intent && (typeof intent === "string" || ["processing", "requires_capture", "succeeded"].includes(intent.status)); });
        },
        send: attemptId => sendEmail({ to: p.email!, subject: p.subject,
          html: renderEmailShell({ title: "Payment reminder", preview: `${p.studentName}. ${new Intl.NumberFormat("en-CA", { style: "currency", currency: p.currency.toUpperCase() }).format(p.amountCents / 100)} outstanding.`, body: p.message.split("\n\n").map(paragraph => `<p>${escapeHtml(paragraph).replaceAll("\n", "<br>")}</p>`).join(""), footer: notificationPreferenceInstructionsHtml, action: { label: "Resolve payment", href: entry.url } }),
          text: `${p.message}\n\nResolve payment: ${entry.url}\n\n${notificationPreferenceInstructionsText}`,
          idempotencyKey: `invoice-reminder:${attemptId}`, timeoutMs: 8000 }),
        record: async (attemptId, sent) => {
          const log = await db.from("invoice_payment_reminders").update({ status: sent ? "sent" : "failed", sent_at: sent ? new Date().toISOString() : null }).eq("program_id", programId).eq("invoice_id", p.invoiceId).eq("attempt_id", attemptId);
          if (log.error) throw log.error;
          await recordFinanceAuditEvent(db, { programId, studentProfileId: p.studentId, actorProfileId: user.id, eventType: sent ? "unpaid_invoice_reminder_sent" : "unpaid_invoice_reminder_failed", summary: sent ? "An unpaid invoice reminder was emailed to the payer." : "An unpaid invoice reminder was not confirmed sent. Check delivery before retrying.", metadata: { invoiceId: p.invoiceId, amountCents: p.amountCents, attemptId } });
        },
      });
      results.push(result);
      outcomes.push({ invoiceId: p.invoiceId, status: result });
      }
    }));
    for (const invoiceId of confirmed.keys()) if (!outcomes.some(o => o.invoiceId === invoiceId)) outcomes.push({ invoiceId, status: "skipped" });
    return reply({ outcomes, sent: results.filter(r => r.startsWith("sent")).length, skipped: confirmed.size - results.length + results.filter(r => r === "skipped").length, failed: results.filter(r => r === "failed").length, warnings: [...new Set([...warnings, ...(results.includes("sent-unrecorded") ? ["Email accepted, but delivery history could not be updated. Do not resend."] : [])])] });
  } catch {
    return reply({ error: "Could not complete reminders. Check delivery history before retrying; some emails may have been sent." }, 503);
  }
}
