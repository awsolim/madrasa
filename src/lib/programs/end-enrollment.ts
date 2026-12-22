import { createHash } from "node:crypto";
import { requireProgramEnrollmentAccess } from "@/lib/programs/auth";
import { getStripe, shouldUseStripeConnect } from "@/lib/stripe/server";
import { isCurrentEnrollmentStatus } from "@/lib/programs/enrollment-status";
import { loadPaymentStanding } from "@/lib/finance/payment-standing";
import { logServerError } from "@/lib/monitoring/log-error";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
const headers = { "Cache-Control": "private, no-store" };
const idOf = (value: string | { id: string } | null) =>
  typeof value === "string" ? value : value?.id;
type EndBody = {
  action?: string;
  confirmed?: boolean;
  previewKey?: string;
  message?: string;
};
export async function endEnrollmentResponse(
  db: SupabaseClient<Database>,
  actorId: string,
  programId: string,
  studentId: string,
  body: EndBody,
  beforeFinalize?: () => Promise<void>,
) {
  try {
    const access = await requireProgramEnrollmentAccess(db, programId, actorId);
    if (!access.ok)
      return Response.json(
        { error: access.error },
        { status: access.status, headers },
      );
    const ready = await db.rpc("enrollment_departure_ready");
    if (ready.error || ready.data !== 2)
      throw Error(
        "The enrollment update is awaiting its database migration. Nothing was changed.",
      );
    if (!body || !["preview", "confirm"].includes(body.action ?? ""))
      return Response.json(
        { error: "Review the enrollment before confirming." },
        { status: 400, headers },
      );
    const [
      programResult,
      enrollmentResult,
      subscriptionResult,
      termsResult,
      requestResult,
      financeResult,
    ] = await Promise.all([
      db
        .from("programs")
        .select("id,title,publication_status,lifecycle_operation_id")
        .eq("id", programId)
        .maybeSingle(),
      db
        .from("enrollments")
        .select("id,status")
        .eq("program_id", programId)
        .eq("student_profile_id", studentId)
        .maybeSingle(),
      db
        .from("program_subscriptions")
        .select("*")
        .eq("program_id", programId)
        .eq("student_profile_id", studentId)
        .maybeSingle(),
      db
        .from("program_payment_terms")
        .select("stripe_subscription_id,stripe_checkout_session_id,status")
        .eq("program_id", programId)
        .eq("student_profile_id", studentId)
        .limit(11),
      db
        .from("enrollment_requests")
        .select("payment_terms_id")
        .eq("program_id", programId)
        .eq("student_profile_id", studentId)
        .maybeSingle(),
      db.rpc("can_manage_program_finances", {
        check_program_id: programId,
        check_profile_id: actorId,
      }),
    ]);
    if (
      [
        programResult,
        enrollmentResult,
        subscriptionResult,
        termsResult,
        requestResult,
        financeResult,
      ].some((result) => result.error)
    )
      throw new Error(
        "The enrollment and billing records could not be verified. Nothing was changed.",
      );
    if (!termsResult.data)
      throw new Error("Billing history could not be loaded.");
    const program = programResult.data,
      enrollment = enrollmentResult.data,
      local = subscriptionResult.data;
    if (!program || !enrollment)
      return Response.json(
        { error: "Student enrollment not found." },
        { status: 404, headers },
      );
    if (
      program.publication_status === "archived" ||
      program.lifecycle_operation_id
    )
      return Response.json(
        { error: "This class is not available for enrollment changes." },
        { status: 409, headers },
      );
    if (!isCurrentEnrollmentStatus(enrollment.status))
      return Response.json({ ended: true }, { headers });
    const ids = [
      ...new Set(
        [
          local?.stripe_subscription_id,
          ...termsResult.data.map((t) => t.stripe_subscription_id),
        ].filter((id): id is string => Boolean(id)),
      ),
    ];
    const checkoutIds = [
      ...new Set(
        [
          ...(local?.status === "checkout_started"
            ? [local.stripe_checkout_session_id]
            : []),
          ...termsResult.data
            .filter((t) =>
              ["payment_required", "checkout_pending"].includes(t.status),
            )
            .map((t) => t.stripe_checkout_session_id),
        ].filter((id): id is string => Boolean(id)),
      ),
    ];
    if (ids.length > 10 || termsResult.data.length > 10)
      throw new Error(
        "Billing history needs individual review before ending enrollment.",
      );
    if (
      shouldUseStripeConnect() &&
      (ids.length || checkoutIds.length) &&
      !local?.stripe_account_id
    )
      throw new Error("The billing account could not be verified.");
    const options = {
      ...(shouldUseStripeConnect() && local?.stripe_account_id
        ? { stripeAccount: local.stripe_account_id }
        : {}),
      timeout: 8000,
      maxNetworkRetries: 0,
    };
    const stripe = ids.length || checkoutIds.length ? getStripe() : null;
    const subscriptions = await Promise.all(
      ids.map(async (id) => {
        const sub = await stripe!.subscriptions.retrieve(id, {}, options);
        const ownsCurrent =
          id === local?.stripe_subscription_id &&
          idOf(sub.customer) === local.stripe_customer_id;
        const ownsHistory =
          sub.metadata.program_id === programId &&
          sub.metadata.student_profile_id === studentId;
        if (!ownsCurrent && !ownsHistory)
          throw new Error(
            "A subscription's ownership needs review. Nothing was changed.",
          );
        return sub;
      }),
    );
    const checkouts = await Promise.all(
      checkoutIds.map(async (id) => {
        const checkout = await stripe!.checkout.sessions.retrieve(
          id,
          {},
          options,
        );
        if (
          checkout.metadata?.program_id !== programId ||
          checkout.metadata.student_profile_id !== studentId
        )
          throw new Error("A pending checkout needs ownership review.");
        if (checkout.status === "complete")
          throw new Error(
            "A checkout was just completed. Refresh the student record before ending enrollment.",
          );
        return checkout;
      }),
    );
    let balanceCents: number | null = null;
    if (financeResult.data && ids.length) {
      const loaded = await loadPaymentStanding(
        db,
        programId,
        studentId,
        undefined,
        false,
      );
      if (loaded.check && loaded.check.group !== "review")
        balanceCents = loaded.check.bills.reduce(
          (sum, bill) => sum + bill.amountCents,
          0,
        );
    } else if (financeResult.data && !ids.length) balanceCents = 0;
    const previewKey = createHash("sha256")
      .update(
        JSON.stringify([
          enrollment.id,
          enrollment.status,
          local?.stripe_subscription_id,
          local?.payment_terms_id,
          requestResult.data?.payment_terms_id,
          subscriptions
            .map((sub) => [sub.id, sub.status, sub.cancel_at_period_end])
            .sort(),
          checkouts.map((session) => [session.id, session.status]).sort(),
          balanceCents,
        ]),
      )
      .digest("hex");

    if (
      body.action === "confirm" &&
      (!body.confirmed || body.previewKey !== previewKey)
    )
      return Response.json(
        {
          error:
            "The enrollment or balance changed. Review it again before confirming.",
        },
        { status: 409, headers },
      );
    if (
      body.message !== undefined &&
      (typeof body.message !== "string" || body.message.length > 1000)
    )
      return Response.json(
        { error: "The message is too long." },
        { status: 400, headers },
      );
    const args = {
      p_program_id: programId,
      p_student_id: studentId,
      p_actor_id: actorId,
      p_enrollment_id: enrollment.id,
      p_subscription_id: local?.stripe_subscription_id ?? null,
      p_terms_id: local?.payment_terms_id ?? null,
      p_request_terms_id: requestResult.data?.payment_terms_id ?? null,
      p_cancelled_ids: ids,
      p_checkout_ids: checkoutIds,
      p_message:
        body.message?.trim() ||
        `Your enrollment in ${program.title} has ended. Future billing has stopped. Existing unpaid balances remain payable.`,
    };
    const preflight = await db.rpc("finish_student_enrollment", {
      ...args,
      p_apply: false,
    });
    if (preflight.error) throw new Error(preflight.error.message);
    if (body.action === "preview")
      return Response.json(
        {
          previewKey,
          balanceCents,
          stopsBilling: subscriptions.some(
            (sub) => !["canceled", "incomplete_expired"].includes(sub.status),
          ),
          cancelsPendingRequests: true,
        },
        { headers },
      );
    if (!preflight.data) {
      for (const checkout of checkouts)
        if (checkout.status === "open") {
          const expired = await stripe!.checkout.sessions.expire(
            checkout.id,
            {},
            options,
          );
          if (expired.status !== "expired")
            throw new Error(
              "Checkout closure is still being confirmed. Recheck enrollment before continuing.",
            );
        }
      for (const sub of subscriptions)
        if (!["canceled", "incomplete_expired"].includes(sub.status)) {
          const ended = await stripe!.subscriptions.cancel(
            sub.id,
            { invoice_now: false, prorate: false },
            {
              ...options,
              idempotencyKey: `end-enrollment:${enrollment.id}:${sub.id}`,
            },
          );
          if (ended.status !== "canceled")
            throw new Error(
              "Billing cancellation is still being confirmed. Recheck before continuing.",
            );
        }
      if (beforeFinalize) await beforeFinalize();
      const saved = await db.rpc("finish_student_enrollment", {
        ...args,
        p_apply: true,
      });
      if (saved.error || !saved.data)
        throw new Error(
          "Billing was stopped, but the enrollment update needs confirmation. Reopen this action to finish; do not start another subscription.",
        );
    }
    return Response.json({ ended: true }, { headers });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not end enrollment.";
    await logServerError(db, {
      source: "programs.students.end-enrollment",
      message,
      context: { programId, studentId },
    }).catch(() => null);
    return Response.json({ error: message }, { status: 409, headers });
  }
}
