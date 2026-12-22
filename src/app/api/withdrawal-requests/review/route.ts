import { endEnrollmentResponse } from "@/lib/programs/end-enrollment";
import { sendPushNotification } from "@/lib/push/send-push";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { getTenantAppUrl } from "@/lib/email/resend";
import { sendProfileNotificationEmails } from "@/lib/email/notifications";
import { logServerError } from "@/lib/monitoring/log-error";
import { getStripe, shouldUseStripeConnect } from "@/lib/stripe/server";
import { recordFinanceAuditEvent } from "@/lib/finance/audit";
import { resolveRefundableCharge } from "@/lib/finance/refundable-charge";

export const runtime = "nodejs";

type ReviewWithdrawalBody = {
  withdrawalRequestId?: string;
  status?: "approved" | "rejected";
  refundAmountCents?: number;
};

export async function POST(request: Request) {
  try {
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
    if (!token) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const body = (await request.json()) as ReviewWithdrawalBody;
    if (!body.withdrawalRequestId || !body.status) {
      return Response.json({ error: "Missing withdrawal review details." }, { status: 400 });
    }

    if (!["approved", "rejected"].includes(body.status)) {
      return Response.json({ error: "Invalid withdrawal decision." }, { status: 400 });
    }
    const refundAmountCents = Math.round(Number(body.refundAmountCents ?? 0));
    if (!Number.isFinite(refundAmountCents) || refundAmountCents < 0) {
      return Response.json({ error: "Refund amount is invalid." }, { status: 400 });
    }

    const supabase = createSupabaseServiceClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser(token);

    if (userError || !user) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const { data: withdrawalRequest, error: requestError } = await supabase
      .from("withdrawal_requests")
      .select("*")
      .eq("id", body.withdrawalRequestId)
      .maybeSingle();

    if (requestError || !withdrawalRequest) {
      return Response.json({ error: requestError?.message ?? "Withdrawal request not found." }, { status: 404 });
    }

    if (withdrawalRequest.status !== "pending") {
      return Response.json({ error: "This withdrawal request has already been reviewed." }, { status: 409 });
    }

    const { data: canManage, error: manageError } = await supabase.rpc("can_manage_program_enrollments", {
      check_program_id: withdrawalRequest.program_id,
      check_profile_id: user.id,
    });

    if (manageError || !canManage) {
      return Response.json({ error: manageError?.message ?? "You cannot review this withdrawal request." }, { status: 403 });
    }

    const now = new Date().toISOString();
    const { data: program } = await supabase.from("programs").select("title, mosque_id, publication_status, lifecycle_operation_id").eq("id", withdrawalRequest.program_id).maybeSingle();
    if (!program) return Response.json({ error: "Class not found." }, { status: 404 });
    if (program.publication_status === "archived" || program.lifecycle_operation_id) {
      return Response.json({ error: "This class is archived or has a class operation in progress. The withdrawal cannot be reviewed yet." }, { status: 409 });
    }
    const { data: mosque } = program ? await supabase.from("mosques").select("slug").eq("id", program.mosque_id).maybeSingle() : { data: null };
    const { data: student } = await supabase.from("profiles").select("full_name, email").eq("id", withdrawalRequest.student_profile_id).maybeSingle();
    const studentLabel = student?.full_name || student?.email || "Student";

    if (body.status === "rejected") {
      const { error: updateError } = await supabase
        .from("withdrawal_requests")
        .update({
          status: "rejected",
          reviewed_by: user.id,
          reviewed_at: now,
          decision_note: "Withdrawal rejected. Enrollment remains active.",
        })
        .eq("id", withdrawalRequest.id);

      if (updateError) {
        return Response.json({ error: updateError.message }, { status: 500 });
      }

      if (program && mosque) {
        const message = `${studentLabel} · ${program.title}\nEnrollment remains active.`;
        await sendPushNotification(supabase, {
          recipientProfileIds: [withdrawalRequest.parent_profile_id, withdrawalRequest.student_profile_id],
          title: `Withdrawal declined · ${program.title}`,
          body: message,
          url: `/m/${mosque.slug}/portal/classes`,
          category: "withdrawals",
        });
        await sendProfileNotificationEmails(supabase, [withdrawalRequest.parent_profile_id, withdrawalRequest.student_profile_id], {
          eventKey: `withdrawal-reviewed:${withdrawalRequest.id}:rejected`,
          category: "withdrawals",
          subject: `Withdrawal declined · ${program.title}`,
          title: "Withdrawal declined",
          preview: `${studentLabel}. Enrollment remains active.`,
          message,
          action: { label: "Open Classes", href: getTenantAppUrl(mosque.slug, "/portal/classes") },
        }).catch(() => null);
      }

      return Response.json({ ok: true });
    }

    const departure = await endEnrollmentResponse(supabase,user.id,withdrawalRequest.program_id,withdrawalRequest.student_profile_id,{action:"preview"});
    const departurePreview = await departure.json();
    if(!departure.ok) return Response.json({error:departurePreview.error},{status:409});
    if(departurePreview.ended && refundAmountCents>0) return Response.json({error:"Enrollment has already ended. Issue any refund from the student's payment history."},{status:409});
    async function endEnrollment(beforeFinalize?:()=>Promise<void>) {
      const response=await endEnrollmentResponse(supabase,user!.id,withdrawalRequest!.program_id,withdrawalRequest!.student_profile_id,{action:"confirm",confirmed:true,previewKey:departurePreview.previewKey},beforeFinalize);
      const result=await response.json();
      if(!response.ok)throw Error(result.error||"Enrollment could not be ended.");
      if(beforeFinalize && !refundId) throw Error("Enrollment was already ended by another action. No refund was issued here; review payment history before continuing.");
    }
    const { data: subscription } = await supabase
      .from("program_subscriptions")
      .select("*")
      .eq("program_id", withdrawalRequest.program_id)
      .eq("student_profile_id", withdrawalRequest.student_profile_id)
      .maybeSingle();

    if (refundAmountCents > 0) {
      const { data: canManageFinances, error: financeAccessError } = await supabase.rpc("can_manage_program_finances", {
        check_program_id: withdrawalRequest.program_id,
        check_profile_id: user.id,
      });
      if (financeAccessError || !canManageFinances) {
        return Response.json({ error: financeAccessError?.message ?? "Finance access is required to issue a refund." }, { status: 403 });
      }
    }

    let refundId: string | null = null;
    if (refundAmountCents > 0) {
      const { data: payment, error: paymentError } = await supabase
        .from("program_payments")
        .select("id,amount_cents,currency,stripe_charge_id,stripe_payment_intent_id,stripe_invoice_id")
        .eq("program_id", withdrawalRequest.program_id)
        .eq("student_profile_id", withdrawalRequest.student_profile_id)
        .order("paid_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (paymentError || !payment) throw new Error(paymentError?.message ?? "No refundable payment was found for this student.");
      if (refundAmountCents > payment.amount_cents) throw new Error("The refund cannot exceed the student's latest recorded payment.");
      const stripeOptions = shouldUseStripeConnect() && subscription?.stripe_account_id ? { stripeAccount: subscription.stripe_account_id } : undefined;
      const resolved = await resolveRefundableCharge(getStripe(), payment, stripeOptions);
      const remainingRefundable = Math.max(0, resolved.charge.amount - resolved.charge.amount_refunded);
      const prior=await getStripe().refunds.list({charge:resolved.charge.id,limit:100},stripeOptions);
      if(prior.has_more) throw Error("Refund history needs individual review before continuing.");
      const existingRefund=prior.data.find(refund=>refund.metadata?.withdrawal_request_id===withdrawalRequest.id);
      if(existingRefund && (existingRefund.amount!==refundAmountCents || !["succeeded","pending"].includes(existingRefund.status||""))) throw Error("This withdrawal already has a different or unsuccessful refund. Review payment history before continuing.");
      if(!existingRefund && refundAmountCents>remainingRefundable) throw new Error("The refund exceeds the latest payment's remaining refundable balance.");
      if (payment.stripe_charge_id !== resolved.charge.id || payment.stripe_payment_intent_id !== resolved.paymentIntentId) {
        const { error: linkError } = await supabase.from("program_payments").update({
          stripe_charge_id: resolved.charge.id,
          stripe_payment_intent_id: resolved.paymentIntentId,
        }).eq("id", payment.id);
        if (linkError) throw linkError;
      }
      // Validate the payment and remaining refundable balance before ending
      // billing. Invalid refund input must leave the subscription untouched.
      await endEnrollment(async () => {
      const refund = existingRefund || await getStripe().refunds.create({
        charge: resolved.charge.id,
        amount: refundAmountCents,
        reason: "requested_by_customer",
        metadata: { withdrawal_request_id: withdrawalRequest.id, program_id: withdrawalRequest.program_id, student_profile_id: withdrawalRequest.student_profile_id, program_payment_id: payment.id },
      }, { ...stripeOptions, idempotencyKey: `withdrawal-refund:${withdrawalRequest.id}` });
      refundId = refund.id;
      await recordFinanceAuditEvent(supabase, {
        programId: withdrawalRequest.program_id,
        studentProfileId: withdrawalRequest.student_profile_id,
        actorProfileId: user.id,
        eventType: "withdrawal_refund_issued",
        summary: `A ${payment.currency.toUpperCase()} ${(refundAmountCents / 100).toFixed(2)} refund was issued when the withdrawal was approved.`,
        metadata: { withdrawalRequestId: withdrawalRequest.id, programPaymentId: payment.id, stripeRefundId: refund.id, amountCents: refundAmountCents, currency: payment.currency },
      });
      });
    }

    if (refundAmountCents === 0) await endEnrollment();

    const { error: updateError } = await supabase
      .from("withdrawal_requests")
      .update({
        status: "approved",
        reviewed_by: user.id,
        reviewed_at: now,
        decision_note: refundAmountCents > 0 ? `Withdrawal approved. Enrollment ended immediately and a ${(refundAmountCents / 100).toFixed(2)} refund was issued.` : "Withdrawal approved. Enrollment ended immediately without a refund.",
      })
      .eq("id", withdrawalRequest.id);

    if (updateError) {
      return Response.json({ error: updateError.message }, { status: 500 });
    }

    const { error: enrollmentUpdateError } = await supabase
      .from("enrollments")
      .update({ status: "withdrawn" })
      .eq("program_id", withdrawalRequest.program_id)
      .eq("student_profile_id", withdrawalRequest.student_profile_id);

    if (enrollmentUpdateError) {
      return Response.json({ error: enrollmentUpdateError.message }, { status: 500 });
    }

    if (program && mosque) {
      const message = `${studentLabel} · ${program.title}\nEnrollment ended.${refundAmountCents > 0 ? ` $${(refundAmountCents / 100).toFixed(2)} refund issued to the original payment method.` : ""}`;
      await sendPushNotification(supabase, {
        recipientProfileIds: [withdrawalRequest.parent_profile_id, withdrawalRequest.student_profile_id],
        title: `Withdrawal approved · ${program.title}`,
        body: message,
        url: `/m/${mosque.slug}/portal/classes`,
        category: "withdrawals",
      });
      await sendProfileNotificationEmails(supabase, [withdrawalRequest.parent_profile_id, withdrawalRequest.student_profile_id], {
        eventKey: `withdrawal-reviewed:${withdrawalRequest.id}:approved`,
        category: "withdrawals",
        subject: `Withdrawal approved · ${program.title}`,
        title: "Withdrawal approved",
        preview: `${studentLabel}. Enrollment ended.${refundAmountCents > 0 ? ` $${(refundAmountCents / 100).toFixed(2)} refund issued.` : ""}`,
        message,
        action: { label: "Open Classes", href: getTenantAppUrl(mosque.slug, "/portal/classes") },
      }).catch(() => null);
    }

    return Response.json({ ok: true, refundId, refundAmountCents });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not review withdrawal request.";
    await logServerError(createSupabaseServiceClient(), {
      source: "withdrawal-requests.review",
      message,
    });
    return Response.json({ error: message }, { status: 500 });
  }
}
