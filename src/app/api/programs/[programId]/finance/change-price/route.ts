import { assertNoScheduleChange } from "@/lib/programs/schedule-changes";
import { getStripe, shouldUseStripeConnect } from "@/lib/stripe/server";
import { getCheckoutOrigin, getPortalReturnPath } from "@/lib/stripe/checkout-url";
import { isActiveStripeSubscriptionStatus } from "@/lib/stripe/subscriptions";
import { monthlyCheckoutPlan, monthlyCheckoutTiming, monthlyOpeningLineItems, monthlyOpeningMetadata } from "@/lib/stripe/billing-anchor";
import { enrollmentProfileFields, hasCompleteEnrollmentProfile } from "@/lib/profile-completion";
import { requireProgramFinanceAccess } from "@/lib/finance/auth";
import { recordFinanceAuditEvent } from "@/lib/finance/audit";
import { readCycleAdjustments } from "@/lib/finance/cycle-adjustment-server";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { logServerError } from "@/lib/monitoring/log-error";

export const runtime = "nodejs";

type ChangePriceRequestBody = {
  studentProfileId?: string;
  amountCents?: number;
  billingMode?: "monthly" | "annual";
  note?: string;
};

export async function POST(request: Request, { params }: { params: Promise<{ programId: string }> }) {
  try {
    const { programId } = await params;
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
    if (!token) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const body = (await request.json()) as ChangePriceRequestBody;
    if (!body.studentProfileId) {
      return Response.json({ error: "Missing student." }, { status: 400 });
    }
    const billingMode = body.billingMode === "annual" ? "annual" : "monthly";
    const amountCents = Math.round(body.amountCents ?? 0);
    if (!amountCents || amountCents < 50) {
      return Response.json({ error: "Enter a valid price." }, { status: 400 });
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
    await assertNoScheduleChange(supabase, programId, body.studentProfileId);
    const exceptions = await readCycleAdjustments(supabase, programId, body.studentProfileId);
    if (exceptions.some(e => e.target === "next" && ["scheduled", "processing"].includes(e.status))) return Response.json({ error: "A one-payment waiver is pending. Review it before changing the payment plan." }, { status: 409 });

    const { data: program, error: programError } = await supabase.from("programs").select("*").eq("id", programId).maybeSingle();
    if (programError || !program) {
      return Response.json({ error: programError?.message ?? "Class not found." }, { status: 404 });
    }
    if (program.lifecycle_operation_id || program.access_ends_at || ["paused", "cancelled", "completed", "archived"].includes(program.lifecycle_status) || program.publication_status === "archived") {
      return Response.json({ error: "Billing plans cannot be changed while the class is paused, ending, or archived." }, { status: 409 });
    }
    if (!program.stripe_product_id) {
      return Response.json({ error: "Stripe is not configured for this class yet." }, { status: 409 });
    }

    const { data: mosque, error: mosqueError } = await supabase.from("mosques").select("*").eq("id", program.mosque_id).maybeSingle();
    if (mosqueError || !mosque) {
      return Response.json({ error: mosqueError?.message ?? "Masjid not found." }, { status: 404 });
    }

    const { data: existingSubscription } = await supabase
      .from("program_subscriptions")
      .select("*")
      .eq("program_id", programId)
      .eq("student_profile_id", body.studentProfileId)
      .maybeSingle();

    const hasActiveSubscription = Boolean(existingSubscription?.stripe_subscription_id && isActiveStripeSubscriptionStatus(existingSubscription.status));

    const [{ data: link }, { data: student }, { data: fallbackRequest }] = await Promise.all([
      supabase
        .from("parent_child_links")
        .select("parent_profile_id")
        .eq("mosque_id", program.mosque_id)
        .eq("child_profile_id", body.studentProfileId)
        .maybeSingle(),
      supabase.from("profiles").select("full_name, email").eq("id", body.studentProfileId).maybeSingle(),
      existingSubscription?.enrollment_request_id
        ? Promise.resolve({ data: null })
        : supabase
            .from("enrollment_requests")
            .select("id")
            .eq("program_id", programId)
            .eq("student_profile_id", body.studentProfileId)
            .eq("status", "approved")
            .order("reviewed_at", { ascending: false })
            .limit(1)
            .maybeSingle(),
    ]);
    const parentProfileId = link?.parent_profile_id ?? existingSubscription?.parent_profile_id ?? null;
    const { data: parent } = parentProfileId
      ? await supabase.from("profiles").select("full_name, email").eq("id", parentProfileId).maybeSingle()
      : { data: null };
    const enrollmentRequestId = existingSubscription?.enrollment_request_id ?? fallbackRequest?.id ?? null;
    if(!hasActiveSubscription) {
      const payer=await supabase.from("profiles").select(enrollmentProfileFields).eq("id",parentProfileId ?? body.studentProfileId).maybeSingle();
      if(payer.error)throw payer.error;
      if(!hasCompleteEnrollmentProfile(payer.data))return Response.json({error:"The student or parent must finish their profile before a new checkout link can be created.",code:"PROFILE_INCOMPLETE"},{status:409});
    }

    const stripeRequestOptions = shouldUseStripeConnect() && mosque.stripe_account_id ? { stripeAccount: mosque.stripe_account_id } : undefined;
    const stripe = getStripe();
    const now = new Date().toISOString();
    const note = body.note?.trim() || null;
    // "annual" means two different things depending on program duration, mirroring
    // src/lib/finance/payment-terms.ts::paymentTypeFor: a genuine recurring yearly Stripe
    // subscription for an ongoing program, or a one-time pay-in-full lump sum for a
    // fixed-duration program.
    const isRecurringAnnual = billingMode === "annual" && Boolean(program.is_ongoing);
    const paymentTermsType = billingMode === "monthly" ? "monthly" : isRecurringAnnual ? "annual" : "pay_in_full";
    const billingMonths =
      billingMode === "monthly" && !program.is_ongoing && program.billing_end_behavior === "fixed_months"
        ? program.billing_duration_months ?? program.duration_months ?? null
        : null;

    if (!hasActiveSubscription) {
      await supabase
        .from("program_payment_terms")
        .update({ status: "superseded", updated_at: now })
        .eq("program_id", programId)
        .eq("student_profile_id", body.studentProfileId)
        .not("status", "in", "(superseded,cancelled,ended)");
    }

    const isRecurring = billingMode === "monthly" || isRecurringAnnual;
    const recurringInterval: "month" | "year" = billingMode === "monthly" ? "month" : "year";
    if (hasActiveSubscription && !isRecurring) {
      return Response.json({ error: "A pay-in-full plan cannot replace an active subscription automatically. Choose monthly, waive future payments, or end the subscription first." }, { status: 409 });
    }

    const { data: terms, error: termsError } = await supabase
      .from("program_payment_terms")
      .insert({
        mosque_id: program.mosque_id,
        program_id: programId,
        enrollment_request_id: enrollmentRequestId,
        student_profile_id: body.studentProfileId,
        parent_profile_id: parentProfileId,
        payment_type: paymentTermsType,
        amount_cents: amountCents,
        currency: "cad",
        billing_months: billingMonths,
        billing_start_behavior: billingMode === "monthly" ? program.billing_start_behavior ?? "on_payment" : "not_applicable",
        monthly_billing_anchor: billingMode === "monthly" ? program.monthly_billing_anchor : "signup_date",
        monthly_billing_timezone: program.schedule_timezone,
        billing_end_behavior: billingMode === "monthly" ? (billingMonths ? "fixed_month_count" : "ongoing_until_cancelled") : isRecurringAnnual ? "ongoing_until_cancelled" : "not_applicable",
        program_start_date_snapshot: program.start_date ?? null,
        program_end_date_snapshot: program.end_date ?? null,
        status: hasActiveSubscription ? "scheduled" : "checkout_pending",
        approved_by: user.id,
        approved_at: now,
        internal_note: note,
        updated_at: now,
      })
      .select("*")
      .single();
    if (termsError || !terms) {
      return Response.json({ error: termsError?.message ?? "Could not create payment terms." }, { status: 500 });
    }

    const dynamicPrice = await stripe.prices.create(
      {
        product: program.stripe_product_id,
        currency: "cad",
        unit_amount: amountCents,
        ...(isRecurring ? { recurring: { interval: recurringInterval } } : {}),
        metadata: {
          payment_terms_id: terms.id,
          program_id: programId,
          mosque_id: program.mosque_id,
          student_profile_id: body.studentProfileId,
          payment_type: billingMode === "monthly" ? "monthly" : "annual",
          billing_months: billingMonths ? String(billingMonths) : "",
          billing_end_behavior: terms.billing_end_behavior,
          changed_by_profile_id: user.id,
        },
      },
      stripeRequestOptions,
    );

    if (hasActiveSubscription && existingSubscription?.stripe_subscription_id) {
      const stripeSubscription = await stripe.subscriptions.retrieve(existingSubscription.stripe_subscription_id, undefined, stripeRequestOptions);
      const existingScheduleId = typeof stripeSubscription.schedule === "string" ? stripeSubscription.schedule : stripeSubscription.schedule?.id ?? null;
      const schedule = existingScheduleId
        ? await stripe.subscriptionSchedules.retrieve(existingScheduleId, undefined, stripeRequestOptions)
        : await stripe.subscriptionSchedules.create({ from_subscription: stripeSubscription.id }, stripeRequestOptions);
      const currentPhase = schedule.phases[0];
      const transitionAt = existingSubscription.current_period_end
        ? Math.floor(new Date(existingSubscription.current_period_end).getTime() / 1000)
        : currentPhase?.end_date;
      if (!transitionAt) throw new Error("The current subscription period could not be determined.");
      const currentItems = (currentPhase?.items ?? stripeSubscription.items.data).map((item) => ({
        price: typeof item.price === "string" ? item.price : item.price.id,
        quantity: item.quantity ?? 1,
      }));
      await stripe.subscriptionSchedules.update(schedule.id, {
        end_behavior: "release",
        phases: [
          { start_date: currentPhase?.start_date ?? "now", end_date: transitionAt, items: currentItems },
          { start_date: transitionAt, items: [{ price: dynamicPrice.id, quantity: 1 }], metadata: {
            payment_terms_id: terms.id,
            enrollment_request_id: enrollmentRequestId ?? "",
            program_id: programId,
            mosque_id: program.mosque_id,
            student_profile_id: body.studentProfileId,
            parent_profile_id: parentProfileId ?? "",
            payment_type: billingMode,
            stripe_price_id: dynamicPrice.id,
          } },
        ],
      }, stripeRequestOptions);
      await supabase.from("program_payment_terms").update({ stripe_subscription_schedule_id: schedule.id, updated_at: now }).eq("id", terms.id);
      await recordFinanceAuditEvent(supabase, {
        programId,
        studentProfileId: body.studentProfileId,
        actorProfileId: user.id,
        eventType: "payment_plan_change_scheduled",
        summary: `Payment plan change scheduled for ${student?.full_name || student?.email || "this student"} at the end of the current paid period: ${(amountCents / 100).toFixed(2)} CAD (${billingMode === "monthly" ? "monthly" : isRecurringAnnual ? "annual subscription" : "pay in full"}).${note ? ` Note: ${note}` : ""}`,
        metadata: { paymentTermsId: terms.id, amountCents, billingMode, stripePriceId: dynamicPrice.id, stripeSubscriptionScheduleId: schedule.id, effectiveAt: new Date(transitionAt * 1000).toISOString(), note },
      });
      return Response.json({ url: null, scheduled: true, effectiveAt: new Date(transitionAt * 1000).toISOString() });
    }

    const origin = getCheckoutOrigin(request);
    const returnPath = getPortalReturnPath(origin, mosque.slug);
    const checkoutMetadata = {
      payment_terms_id: terms.id,
      enrollment_request_id: enrollmentRequestId ?? "",
      program_id: programId,
      mosque_id: program.mosque_id,
      student_profile_id: body.studentProfileId,
      parent_profile_id: parentProfileId ?? "",
      stripe_account_id: mosque.stripe_account_id,
      payment_type: billingMode === "monthly" ? "monthly" : "annual",
      billing_months: billingMonths ? String(billingMonths) : "",
      billing_end_behavior: terms.billing_end_behavior,
      stripe_price_id: dynamicPrice.id,
    };
    const monthlyPlan = billingMode === "monthly" ? monthlyCheckoutPlan(program) : null;
    Object.assign(checkoutMetadata, monthlyOpeningMetadata(monthlyPlan, amountCents));
    if (monthlyPlan?.waiveOpeningPeriod) Object.assign(checkoutMetadata, {
      opening_period_waived: "true",
      first_charge_at: new Date(monthlyPlan.billingAnchor! * 1000).toISOString(),
    });

    const session = await stripe.checkout.sessions.create(
      {
        mode: isRecurring ? "subscription" : "payment",
        line_items: [{ price: dynamicPrice.id, quantity: 1 }, ...monthlyOpeningLineItems(monthlyPlan, program.stripe_product_id!, amountCents)],
        ...(monthlyPlan?.waiveOpeningPeriod ? { payment_method_collection: "always" as const,
          custom_text: { submit: { message: "No payment today. Monthly tuition begins on the next first of the month." } },
        } : monthlyPlan?.chargeFullOpeningPeriod ? {
          custom_text: { submit: { message: "The full opening month's tuition is due today. Monthly payments then renew on the first of each month." } },
        } : {}),
        customer_email: parent?.email ?? student?.email ?? undefined,
        success_url: `${origin}${returnPath}?payment=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}${returnPath}?payment=cancelled`,
        ...(isRecurring ? { subscription_data: { metadata: checkoutMetadata, ...monthlyCheckoutTiming(monthlyPlan) } } : {}),
        metadata: checkoutMetadata,
      },
      stripeRequestOptions,
    );

    await supabase.from("program_subscriptions").upsert(
      {
        mosque_id: program.mosque_id,
        program_id: programId,
        student_profile_id: body.studentProfileId,
        parent_profile_id: parentProfileId,
        enrollment_request_id: enrollmentRequestId,
        payment_terms_id: terms.id,
        stripe_account_id: mosque.stripe_account_id,
        stripe_checkout_session_id: session.id,
        stripe_price_id: dynamicPrice.id,
        payment_type: billingMode === "monthly" ? "monthly" : "annual",
        amount_cents: amountCents,
        billing_months: billingMonths,
        currency: "cad",
        status: "checkout_started",
        payment_paused: false,
        payment_paused_until: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "program_id,student_profile_id" },
    );

    await supabase
      .from("program_payment_terms")
      .update({ stripe_checkout_session_id: session.id, updated_at: new Date().toISOString() })
      .eq("id", terms.id);

    await recordFinanceAuditEvent(supabase, {
      programId,
      studentProfileId: body.studentProfileId,
      actorProfileId: user.id,
      eventType: "price_changed",
      summary: `New checkout link sent to ${student?.full_name || student?.email || "this student"} for ${(amountCents / 100).toFixed(2)} CAD (${billingMode === "monthly" ? "monthly" : isRecurringAnnual ? "annual subscription" : "pay in full"}).${note ? ` Note: ${note}` : ""}`,
      metadata: { paymentTermsId: terms.id, amountCents, billingMode, billingMonths, stripePriceId: dynamicPrice.id, checkoutSessionId: session.id, note },
    });

    return Response.json({ url: session.url });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not change price.";
    await logServerError(createSupabaseServiceClient(), {
      source: "programs.finance.change-price",
      message,
      context: { ...(await params) },
    });
    return Response.json({ error: message }, { status: 500 });
  }
}
