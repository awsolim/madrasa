import { getStripe, shouldUseStripeConnect } from "@/lib/stripe/server";
import { getCheckoutOrigin, getRegistrationConfirmationPath } from "@/lib/stripe/checkout-url";
import { ensurePaymentTermsForRequest, markPaymentTermsCheckoutStarted } from "@/lib/finance/payment-terms";
import { toProgramStatusFields } from "@/lib/programs/status";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { logServerError } from "@/lib/monitoring/log-error";
import { monthlyCheckoutPlan, monthlyCheckoutTiming, monthlyOpeningLineItems, monthlyOpeningMetadata } from "@/lib/stripe/billing-anchor";
import { hasCompleteEnrollmentProfile } from "@/lib/profile-completion";
import { openingCycleAdjustment } from "@/lib/finance/cycle-adjustment-server";
import { billingMonthBounds } from "@/lib/finance/billing-month";

export const runtime = "nodejs";

type CheckoutRequestBody = {
  enrollmentRequestId?: string;
};

export async function POST(request: Request) {
  try {
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
    if (!token) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const body = (await request.json()) as CheckoutRequestBody;
    if (!body.enrollmentRequestId) {
      return Response.json({ error: "Missing enrollment request." }, { status: 400 });
    }

    const supabase = createSupabaseServiceClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser(token);

    if (userError || !user) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const { data: enrollmentRequest, error: requestError } = await supabase
      .from("enrollment_requests")
      .select("*")
      .eq("id", body.enrollmentRequestId)
      .maybeSingle();

    if (requestError || !enrollmentRequest) {
      return Response.json({ error: requestError?.message ?? "Enrollment request not found." }, { status: 404 });
    }

    const ownsRequest = enrollmentRequest.student_profile_id === user.id || enrollmentRequest.parent_profile_id === user.id;
    if (!ownsRequest) {
      return Response.json({ error: "You cannot pay for this request." }, { status: 403 });
    }
    if (enrollmentRequest.student_profile_id !== user.id) {
      const { data: familyLink, error: familyError } = await supabase
        .from("parent_child_links")
        .select("id")
        .eq("parent_profile_id", user.id)
        .eq("child_profile_id", enrollmentRequest.student_profile_id)
        .eq("mosque_id", enrollmentRequest.mosque_id)
        .maybeSingle();
      if (familyError) throw familyError;
      if (!familyLink) {
        return Response.json({ error: "This child is no longer linked to your account." }, { status: 403 });
      }
    }

    if (enrollmentRequest.status !== "approved") {
      return Response.json({ error: "This request has not been approved yet." }, { status: 409 });
    }
    if (enrollmentRequest.admission_completed_at) {
      return Response.json({ error: "This registration has already been completed." }, { status: 409 });
    }

    const [{ data: program, error: programError }, { data: mosque, error: mosqueError }, { data: profile, error: profileError }, { data: existingSubscription, error: subscriptionError }] = await Promise.all([
      supabase.from("programs").select("*").eq("id", enrollmentRequest.program_id).maybeSingle(),
      supabase.from("mosques").select("*").eq("id", enrollmentRequest.mosque_id).maybeSingle(),
      supabase.from("profiles").select("*").eq("id", user.id).maybeSingle(),
      supabase
        .from("program_subscriptions")
        .select("status")
        .eq("program_id", enrollmentRequest.program_id)
        .eq("student_profile_id", enrollmentRequest.student_profile_id)
        .maybeSingle(),
    ]);

    if (programError || mosqueError || subscriptionError) throw programError || mosqueError || subscriptionError;
    if (!program || !mosque) {
      return Response.json({ error: "Class payment details could not be loaded." }, { status: 404 });
    }
    if (program.mosque_id !== enrollmentRequest.mosque_id) {
      return Response.json({ error: "This registration does not belong to this masjid." }, { status: 409 });
    }
    if(profileError)throw profileError;
    if (!hasCompleteEnrollmentProfile(profile)) {
      return Response.json({ error: "Finish your profile before completing registration.", code: "PROFILE_INCOMPLETE" }, { status: 409 });
    }

    const programStatusFields = toProgramStatusFields(program);
    if (program.lifecycle_operation_id || program.access_ends_at || programStatusFields.publicationStatus === "draft" || ["paused", "cancelled", "archived", "completed"].includes(programStatusFields.lifecycleStatus)) {
      return Response.json({ error: "This program is no longer available for payment." }, { status: 409 });
    }

    const paymentTerms = await ensurePaymentTermsForRequest(supabase, enrollmentRequest.id, user.id);
    if (paymentTerms.status === "superseded" || paymentTerms.status === "cancelled" || paymentTerms.status === "ended") {
      return Response.json({ error: "These payment terms are no longer active." }, { status: 409 });
    }
    if (paymentTerms.payment_type === "free" || paymentTerms.payment_type === "waived") {
      return Response.json({ error: "Payment is not required for this registration." }, { status: 409 });
    }

    // Unpaid renewals must use payment recovery, not create a second subscription.
    // An abandoned checkout or an ended subscription may be retried normally.
    if (existingSubscription && ["active", "trialing", "past_due", "unpaid", "paused"].includes(existingSubscription.status?.toLowerCase() ?? "")) {
      return Response.json({ error: "A subscription already exists. Open Payments to resolve its status." }, { status: 409 });
    }

    // "annual" pricing is either a one-time lump sum (pay_in_full, for a fixed-duration
    // program) or a genuine recurring yearly subscription (annual, for an ongoing program) —
    // see payment-terms.ts's paymentTypeFor(). Everything downstream that only cares about
    // "was money charged as monthly or annual pricing" uses paymentType; everything that cares
    // about "does this create a recurring Stripe subscription" uses isRecurring/recurringInterval.
    const isRecurringMonthly = paymentTerms.payment_type === "monthly";
    const isRecurringAnnual = paymentTerms.payment_type === "annual";
    const isOneTimeAnnual = paymentTerms.payment_type === "pay_in_full";
    const isRecurring = isRecurringMonthly || isRecurringAnnual;
    const paymentType: "monthly" | "annual" = isRecurringMonthly ? "monthly" : "annual";
    const approvedAmount = paymentTerms.amount_cents;
    if (!approvedAmount || approvedAmount < 50) {
      return Response.json(
        { error: `This approval does not have a valid ${paymentType === "annual" ? (isOneTimeAnnual ? "one-time annual" : "annual") : "monthly"} price.` },
        { status: 409 },
      );
    }

    const stripeRequestOptions = shouldUseStripeConnect() && mosque.stripe_account_id ? { stripeAccount: mosque.stripe_account_id } : undefined;

    const origin = getCheckoutOrigin(request);
    const returnPath = getRegistrationConfirmationPath(origin, mosque.slug, enrollmentRequest.id);
    const stripe = getStripe();
    const productId = program.stripe_product_id;
    if (!productId) {
      return Response.json({ error: "Stripe is not configured for this class yet." }, { status: 409 });
    }

    const dynamicPrice = await stripe.prices.create(
      {
        product: productId,
        currency: "cad",
        unit_amount: approvedAmount,
        ...(isRecurringMonthly ? { recurring: { interval: "month" as const } } : isRecurringAnnual ? { recurring: { interval: "year" as const } } : {}),
        metadata: {
          payment_terms_id: paymentTerms.id,
          enrollment_request_id: enrollmentRequest.id,
          mosque_id: enrollmentRequest.mosque_id,
          program_id: enrollmentRequest.program_id,
          student_profile_id: enrollmentRequest.student_profile_id,
          payment_type: paymentType,
          billing_months: paymentTerms.billing_months ? String(paymentTerms.billing_months) : "",
          billing_end_behavior: paymentTerms.billing_end_behavior,
        },
      },
      stripeRequestOptions,
    );

    const checkoutMetadata = {
      payment_terms_id: paymentTerms.id,
      enrollment_request_id: enrollmentRequest.id,
      mosque_id: enrollmentRequest.mosque_id,
      program_id: enrollmentRequest.program_id,
      student_profile_id: enrollmentRequest.student_profile_id,
      parent_profile_id: enrollmentRequest.parent_profile_id ?? "",
      stripe_account_id: mosque.stripe_account_id,
      payment_type: paymentType,
      billing_months: paymentTerms.billing_months ? String(paymentTerms.billing_months) : "",
      billing_end_behavior: paymentTerms.billing_end_behavior,
      stripe_price_id: dynamicPrice.id,
    };
    const openingAdjustment = isRecurringMonthly ? await openingCycleAdjustment(supabase, program.id, enrollmentRequest.student_profile_id, enrollmentRequest.id, program.schedule_timezone || "UTC") : null;
    if (openingAdjustment && billingMonthBounds(openingAdjustment.month, program.schedule_timezone || "UTC").end - Date.now() / 1000 < 31 * 60) throw new Error("This month's exception is closing. Ask the director to review registration next month.");
    if (openingAdjustment) Object.assign(checkoutMetadata, { cycle_adjustment_id: openingAdjustment.id });
    const monthlyPlan = isRecurringMonthly
      ? monthlyCheckoutPlan({ id: program.id, monthly_billing_anchor: program.monthly_billing_anchor === "first_of_month" ? "first_of_month" : paymentTerms.monthly_billing_anchor, schedule_timezone: program.schedule_timezone, openingWaiver: Boolean(openingAdjustment) })
      : null;
    Object.assign(checkoutMetadata, monthlyOpeningMetadata(monthlyPlan, approvedAmount));
    if (monthlyPlan?.waiveOpeningPeriod) {
      Object.assign(checkoutMetadata, {
        opening_period_waived: "true",
        first_charge_at: new Date(monthlyPlan.billingAnchor! * 1000).toISOString(),
        waiver_reason: openingAdjustment ? openingAdjustment.reason : monthlyPlan.waiverReason === "november_2026"
          ? "Al Tarteel November 2026 opening-period waiver; normal monthly billing begins December 1."
          : "Registration after the 25th: opening month waived; monthly billing begins on the next first.",
      });
    }
    const session = await stripe.checkout.sessions.create(
      {
        mode: isRecurring ? "subscription" : "payment",
        ...(openingAdjustment ? { expires_at: Math.floor(Math.min(Date.now() / 1000 + 23 * 3600, billingMonthBounds(openingAdjustment.month, program.schedule_timezone || "UTC").end)) } : {}),
        ...(monthlyPlan?.waiveOpeningPeriod ? {
          payment_method_collection: "always" as const,
          custom_text: { submit: { message: `No payment today. Your first monthly payment is on ${new Date(monthlyPlan.billingAnchor! * 1000).toLocaleDateString("en-CA", { timeZone: program.schedule_timezone || "UTC", month: "long", day: "numeric", year: "numeric" })}, then on the first of each month.` } },
        } : {}),
        ...(monthlyPlan?.chargeFullOpeningPeriod ? {
          custom_text: { submit: { message: "The full opening month's tuition is due today. Monthly payments then renew on the first of each month." } },
        } : {}),
        line_items: [{ price: dynamicPrice.id, quantity: 1 }, ...monthlyOpeningLineItems(monthlyPlan, productId, approvedAmount)],
        customer_email: profile?.email ?? user.email ?? undefined,
        client_reference_id: enrollmentRequest.id,
        success_url: `${origin}${returnPath}?result=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}${returnPath}?result=cancelled`,
        ...(isRecurring ? { subscription_data: {
          metadata: checkoutMetadata,
          ...monthlyCheckoutTiming(monthlyPlan),
        } } : {}),
        metadata: checkoutMetadata,
      },
      stripeRequestOptions,
    );

    const { error: subscriptionSaveError } = await supabase.from("program_subscriptions").upsert(
      {
        mosque_id: enrollmentRequest.mosque_id,
        program_id: enrollmentRequest.program_id,
        student_profile_id: enrollmentRequest.student_profile_id,
        parent_profile_id: enrollmentRequest.parent_profile_id,
        enrollment_request_id: enrollmentRequest.id,
        payment_terms_id: paymentTerms.id,
        stripe_account_id: mosque.stripe_account_id,
        stripe_checkout_session_id: session.id,
        // A new checkout has not created a subscription yet. Preserve old
        // subscription history on payment terms, not on this current attempt.
        stripe_subscription_id: null,
        stripe_customer_id: null,
        stripe_subscription_schedule_id: null,
        current_period_start: null,
        current_period_end: null,
        cancel_at_period_end: false,
        payment_paused: false,
        payment_paused_until: null,
        payment_waived: false,
        payment_waived_reason: null,
        payment_waived_at: null,
        ended_at: null,
        stripe_price_id: dynamicPrice.id,
        payment_type: paymentType,
        amount_cents: approvedAmount,
        billing_months: paymentTerms.billing_months,
        currency: paymentTerms.currency,
        status: "checkout_started",
        updated_at: new Date().toISOString(),
      },
      { onConflict: "program_id,student_profile_id" },
    );

    try {
      if (subscriptionSaveError) throw subscriptionSaveError;
      await markPaymentTermsCheckoutStarted(supabase, {
        paymentTermsId: paymentTerms.id,
        stripeCheckoutSessionId: session.id,
        stripePriceId: dynamicPrice.id,
      });
      if (isRecurringMonthly) {
        const currentAdjustment = await openingCycleAdjustment(supabase, program.id, enrollmentRequest.student_profile_id, enrollmentRequest.id, program.schedule_timezone || "UTC");
        if ((currentAdjustment?.id ?? null) !== (openingAdjustment?.id ?? null)) throw new Error("Your opening payment changed. Please start Checkout again to see the updated amount.");
      }
      const { data: currentProgram, error: currentError } = await supabase.from("programs").select("lifecycle_operation_id,access_ends_at,lifecycle_status,publication_status").eq("id", program.id).single();
      if (currentError || currentProgram.lifecycle_operation_id || currentProgram.access_ends_at || ["paused", "cancelled", "completed", "archived"].includes(currentProgram.lifecycle_status) || currentProgram.publication_status === "archived") {
        throw new Error("The class is no longer accepting payments.");
      }
    } catch (error) {
      await stripe.checkout.sessions.expire(session.id, {}, stripeRequestOptions);
      throw error;
    }

    return Response.json({ url: session.url });
  } catch (error) {
    // PostgREST errors are plain objects, not Error instances. Preserve their
    // message/code in server logs instead of replacing the diagnostic evidence.
    const databaseError = error && typeof error === "object" ? error as { message?: unknown; code?: unknown } : null;
    const message = typeof databaseError?.message === "string" ? databaseError.message : "Could not start checkout.";
    const code = typeof databaseError?.code === "string" ? databaseError.code : null;
    await logServerError(createSupabaseServiceClient(), {
      source: "stripe.checkout",
      message,
      context: { code },
    });
    return Response.json({ error: code === "23514" ? "Checkout could not be prepared. Please contact the class director so we can resolve this." : message }, { status: 500 });
  }
}
