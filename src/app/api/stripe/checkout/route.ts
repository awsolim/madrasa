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
import { prepareOpeningCheckout, openingTuitionLineItems, openingIntegrationIdentifier } from "@/lib/finance/opening-tuition-server";

export const runtime = "nodejs";

type CheckoutRequestBody = {
  enrollmentRequestId?: string;
  openingMonth?: string;
  openingTotalCents?: number;
  openingAgreementKey?: string;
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
    const openingAdjustment = isRecurringMonthly ? await openingCycleAdjustment(supabase, program.id, enrollmentRequest.student_profile_id, enrollmentRequest.id, program.schedule_timezone || "UTC") : null;
    const capacityReservation = await supabase.rpc("reserve_schedule_checkout" as never, { p_terms: paymentTerms.id } as never);
    if (capacityReservation.error) throw new Error(capacityReservation.error.message);
    if (paymentTerms.opening_tuition && openingAdjustment) throw new Error("An opening-month adjustment already exists. Ask the director to review it before checkout.");
    const opening = isRecurringMonthly ? await prepareOpeningCheckout(supabase, paymentTerms, program, origin, stripeRequestOptions, { month: body.openingMonth, totalCents: body.openingTotalCents, agreementKey: body.openingAgreementKey }) : null;
    const openingQuote = opening?.quote;
    if (openingQuote && (body.openingMonth !== openingQuote.currentMonth || body.openingTotalCents !== openingQuote.totalCents)) return Response.json({ error: "Tuition changed. Review the updated amount before continuing.", code: "TUITION_CHANGED" }, { status: 409 });
    if (opening?.existingUrl) return Response.json({ url: opening.existingUrl });

    // Collect the explicit tuition items now, without adding Stripe's automatic
    // prorated recurring item. A product-scoped discount applies only to that
    // first invoice, never to the separately named tuition items or renewals.
    // Unlike Checkout trial_end, this also works within 48 hours of month-end.
    const openingCoupon = openingQuote && !openingQuote.useTrial && openingQuote.totalCents > 0 ? await stripe.coupons.create({
      percent_off: 100, duration: "once", applies_to: { products: [openingQuote.productId] },
      name: "Opening tuition billed separately", max_redemptions: 1,
      metadata: { payment_terms_id: paymentTerms.id, opening_quote_id: openingQuote.id },
    }, { ...stripeRequestOptions, idempotencyKey: `opening-coupon:${openingQuote.id}` }) : null;

    const dynamicPrice = await stripe.prices.create(
      {
        product: openingQuote?.productId ?? productId,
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
      { ...stripeRequestOptions, ...(openingQuote ? { idempotencyKey: `opening-price:${openingQuote.id}` } : {}) },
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
    if (openingAdjustment && billingMonthBounds(openingAdjustment.month, program.schedule_timezone || "UTC").end - Date.now() / 1000 < 31 * 60) throw new Error("This month's exception is closing. Ask the director to review registration next month.");
    if (openingAdjustment) Object.assign(checkoutMetadata, { cycle_adjustment_id: openingAdjustment.id });
    const monthlyPlan = isRecurringMonthly && !openingQuote
      ? monthlyCheckoutPlan({ id: program.id, monthly_billing_anchor: program.monthly_billing_anchor === "first_of_month" ? "first_of_month" : paymentTerms.monthly_billing_anchor, schedule_timezone: program.schedule_timezone, openingWaiver: Boolean(openingAdjustment) })
      : null;
    Object.assign(checkoutMetadata, monthlyOpeningMetadata(monthlyPlan, approvedAmount));
    if (openingQuote) Object.assign(checkoutMetadata, { opening_tuition: openingQuote.metadata, opening_quote_id: openingQuote.id, first_charge_at: new Date(openingQuote.renewalAt * 1000).toISOString() });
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
        ...(openingQuote ? {
          expires_at: openingQuote.expiresAt,
          integration_identifier: openingIntegrationIdentifier(openingQuote),
          payment_method_collection: "always" as const,
          ...(openingCoupon ? { discounts: [{ coupon: openingCoupon.id }] } : {}),
          custom_text: { submit: { message: `${new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(openingQuote.totalCents / 100)} due now. ${openingQuote.noFutureCharges ? "This is the final approved month. No further tuition payments." : `Then ${new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(approvedAmount / 100)} monthly from ${new Date(openingQuote.renewalAt * 1000).toLocaleDateString("en-CA", { timeZone: program.schedule_timezone || "UTC", month: "long", day: "numeric", year: "numeric" })}.`}` } },
        } : {}),
        ...(openingAdjustment ? { expires_at: Math.floor(Math.min(Date.now() / 1000 + 23 * 3600, billingMonthBounds(openingAdjustment.month, program.schedule_timezone || "UTC").end)) } : {}),
        ...(monthlyPlan?.waiveOpeningPeriod ? {
          payment_method_collection: "always" as const,
          custom_text: { submit: { message: `No payment today. Your first monthly payment is on ${new Date(monthlyPlan.billingAnchor! * 1000).toLocaleDateString("en-CA", { timeZone: program.schedule_timezone || "UTC", month: "long", day: "numeric", year: "numeric" })}, then on the first of each month.` } },
        } : {}),
        ...(monthlyPlan?.chargeFullOpeningPeriod ? {
          custom_text: { submit: { message: "The full opening month's tuition is due today. Monthly payments then renew on the first of each month." } },
        } : {}),
        line_items: [{ price: dynamicPrice.id, quantity: 1 }, ...(openingQuote ? openingTuitionLineItems(openingQuote) : monthlyOpeningLineItems(monthlyPlan, productId, approvedAmount))],
        customer_email: profile?.email ?? user.email ?? undefined,
        client_reference_id: enrollmentRequest.id,
        success_url: `${origin}${returnPath}?result=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}${returnPath}?result=cancelled`,
        ...(isRecurring ? { subscription_data: {
          metadata: checkoutMetadata,
          ...monthlyCheckoutTiming(monthlyPlan),
          ...(openingQuote ? openingQuote.useTrial ? { trial_end: openingQuote.renewalAt } : { billing_cycle_anchor: openingQuote.renewalAt, proration_behavior: openingCoupon ? "create_prorations" as const : "none" as const } : {}),
        } } : {}),
        metadata: checkoutMetadata,
      },
      { ...stripeRequestOptions, ...(openingQuote ? { idempotencyKey: `opening-checkout:${openingQuote.id}` } : {}) },
    );

    if (openingQuote && session.status && session.status !== "open") {
      if (session.status === "expired") await supabase.from("program_payment_terms").update({ opening_checkout_quote: null, stripe_checkout_session_id: null }).eq("id", paymentTerms.id).eq("opening_checkout_quote->>id", openingQuote.id);
      return Response.json({ error: session.status === "expired" ? "That checkout expired. Please try again." : "Your checkout is being confirmed. Refresh shortly." }, { status: 409 });
    }
    if (openingQuote && session.amount_total !== openingQuote.totalCents) {
      await stripe.checkout.sessions.expire(session.id, {}, stripeRequestOptions);
      await supabase.from("program_payment_terms").update({ opening_checkout_quote: null, stripe_checkout_session_id: null }).eq("id", paymentTerms.id).eq("opening_checkout_quote->>id", openingQuote.id);
      throw new Error("Stripe's checkout total did not match the approved tuition. No payment link was opened; contact the class director.");
    }
    const subscriptionPayload = {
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
      };
    const { error: subscriptionSaveError } = openingQuote
      ? await supabase.rpc("record_opening_checkout", { p_terms_id: paymentTerms.id, p_quote_id: openingQuote.id, p_session_id: session.id, p_price_id: dynamicPrice.id, p_subscription: subscriptionPayload })
      : await supabase.from("program_subscriptions").upsert(subscriptionPayload, { onConflict: "program_id,student_profile_id" });

    try {
      if (subscriptionSaveError) throw subscriptionSaveError;
      if (!openingQuote) await markPaymentTermsCheckoutStarted(supabase, {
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
      if (openingQuote) await supabase.from("program_payment_terms").update({ opening_checkout_quote: null, stripe_checkout_session_id: null }).eq("id", paymentTerms.id).eq("opening_checkout_quote->>id", openingQuote.id);
      throw error;
    }

    return Response.json({ url: session.url });
  } catch (error) {
    // PostgREST errors are plain objects, not Error instances. Preserve their
    // message/code in server logs instead of replacing the diagnostic evidence.
    const databaseError = error && typeof error === "object" ? error as { message?: unknown; code?: unknown } : null;
    const message = typeof databaseError?.message === "string" ? databaseError.message : "Could not start checkout.";
    const code = typeof databaseError?.code === "string" ? databaseError.code : null;
    if (code === "TUITION_CHANGED") return Response.json({ error: message, code }, { status: 409 });
    await logServerError(createSupabaseServiceClient(), {
      source: "stripe.checkout",
      message,
      context: { code },
    });
    return Response.json({ error: code === "23514" ? "Checkout could not be prepared. Please contact the class director so we can resolve this." : message }, { status: 500 });
  }
}
