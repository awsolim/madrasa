import "server-only";
import type Stripe from "stripe";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/supabase/types";
import { getStripe, shouldUseStripeConnect } from "@/lib/stripe/server";
import { liveScheduleChangeStates } from "./schedule-change-policy";
import { sendProfileNotificationEmails } from "@/lib/email/notifications";
import { getTenantAppUrl } from "@/lib/email/resend";
import { sendPushNotification } from "@/lib/push/send-push";
import { madrasaSupport } from "@/lib/help/contact";
import { immediateTransitionQuote } from "./section-transition";
import { transitionEmailNotice } from "./transition-message";

type DB = SupabaseClient<Database>;
type RequestRow =
  Database["public"]["Tables"]["program_track_switch_requests"]["Row"];
export type ChangeDetails = {
  snapshot: Record<string, Json>;
  programTitle: string;
  studentName: string;
  timeZone: string;
  fromNames: string[];
  toNames: string[];
  oldAmountCents: number;
  amountCents: number;
  paymentType: string;
  priceChanged: boolean;
  requiresAcceptance: boolean;
  transitionMonth?: string | null;
  transitionDeadlineMonth?: string | null;
  acceptBefore?: string | null;
  attendanceOnAcceptance?: boolean;
  attendanceAppliedAt?: string;
  originalSnapshot?: Record<string, Json>;
  renewalAt: string | null;
  stripeAccountId: string | null;
  originalScheduleId: string | null;
  finishedOriginalScheduleId?: string;
  originalSchedule?: Json;
  scheduleId?: string;
  newPriceId?: string;
  configured?: boolean;
  error?: string;
  errorAt?: string;
};
export type ScheduleChange = Omit<
  RequestRow,
  "change_details" | "effective_at" | "recipient_profile_id"
> & {
  change_details: ChangeDetails;
  effective_at: string;
  recipient_profile_id: string;
};
export async function scheduleRPC<T>(
  db: DB,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await db.rpc(name as never, args as never);
  if (error) throw Error(error.message);
  return data as T;
}
const idOf = (value: string | { id: string } | null) =>
  typeof value === "string" ? value : (value?.id ?? null);

export async function assertNoScheduleChange(
  db: DB,
  programId: string,
  studentId: string,
) {
  const result = await db
    .from("program_track_switch_requests")
    .select("id")
    .eq("program_id", programId)
    .eq("student_profile_id", studentId)
    .not("change_details", "is", null)
    .in("status", liveScheduleChangeStates)
    .limit(1);
  if (result.error)
    throw Error("Schedule changes could not be checked. Please retry.");
  if (result.data.length)
    throw Error(
      "A schedule change is pending. Open Change schedule and cancel or finish it before changing billing or ending enrollment.",
    );
}

export async function scheduleChangePreview(
  db: DB,
  programId: string,
  studentId: string,
) {
  const [program, enrollment, tracks, student, local, application] =
    await Promise.all([
      db.from("programs").select("*").eq("id", programId).single(),
      db
        .from("enrollments")
        .select("*")
        .eq("program_id", programId)
        .eq("student_profile_id", studentId)
        .single(),
      db
        .from("program_tracks")
        .select("*")
        .eq("program_id", programId)
        .order("name"),
      db.from("profiles").select("*").eq("id", studentId).single(),
      db
        .from("program_subscriptions")
        .select("*")
        .eq("program_id", programId)
        .eq("student_profile_id", studentId)
        .maybeSingle(),
      db
        .from("enrollment_requests")
        .select("parent_profile_id,payment_terms_id")
        .eq("program_id", programId)
        .eq("student_profile_id", studentId)
        .maybeSingle(),
    ]);
  if (
    [program, enrollment, tracks, student, local, application].some(
      (r) => r.error,
    ) ||
    !program.data ||
    !enrollment.data ||
    !tracks.data ||
    !student.data
  )
    throw Error("Schedule details could not be loaded.");
  const p = program.data,
    e = enrollment.data,
    s = local.data;
  if (e.status !== "active")
    throw Error("Use Invite back for a student who has withdrawn.");
  if (
    p.publication_status !== "published" ||
    p.lifecycle_operation_id ||
    p.access_ends_at ||
    !["active", "upcoming"].includes(p.lifecycle_status)
  )
    throw Error("This class is not available for schedule changes.");
  const snapshot = await scheduleRPC<Record<string, Json>>(
    db,
    "schedule_change_snapshot",
    { p_enrollment_id: e.id },
  );
  const currentTracks = (snapshot.tracks as string[]).length
    ? (snapshot.tracks as string[])
    : e.program_track_id
      ? [e.program_track_id]
      : [];
  let recipient = studentId;
  if (
    student.data.account_type === "child" ||
    application.data?.parent_profile_id
  ) {
    const links = await db
      .from("parent_child_links")
      .select("parent_profile_id")
      .eq("mosque_id", p.mosque_id)
      .eq("child_profile_id", studentId);
    if (links.error)
      throw Error("The parent relationship could not be checked.");
    const ids = [...new Set(links.data.map((l) => l.parent_profile_id))];
    const preferred = application.data?.parent_profile_id;
    recipient =
      preferred && ids.includes(preferred)
        ? preferred
        : ids.length === 1
          ? ids[0]
          : "";
    if (!recipient)
      throw Error(
        "Link and verify the child's parent before changing their schedule.",
      );
  }
  const terms = s?.payment_terms_id
    ? await db
        .from("program_payment_terms")
        .select("*")
        .eq("id", s.payment_terms_id)
        .single()
    : { data: null, error: null };
  if (terms.error) throw Error("The payment agreement could not be checked.");
  const mosque = await db
    .from("mosques")
    .select("slug,stripe_account_id")
    .eq("id", p.mosque_id)
    .single();
  if (mosque.error) throw Error("Masjid details could not be loaded.");
  const amount = s?.amount_cents ?? terms.data?.amount_cents ?? 0;
  const stripeOptions: Stripe.RequestOptions = {
    timeout: 8000,
    maxNetworkRetries: 0,
    ...(shouldUseStripeConnect() && mosque.data.stripe_account_id
      ? { stripeAccount: mosque.data.stripe_account_id }
      : {}),
  };
  const otherPlans = await db
    .from("program_payment_terms")
    .select("id")
    .eq("program_id", programId)
    .eq("student_profile_id", studentId)
    .eq("status", "scheduled")
    .limit(1);
  if (otherPlans.error)
    throw Error("Future payment terms could not be checked.");
  if (otherPlans.data.length)
    throw Error(
      "An existing future payment plan needs review before changing the schedule.",
    );
  let renewalAt: string | null = null,
    priceEditable = false,
    originalScheduleId: string | null = null;
  if (
    s?.stripe_subscription_id &&
    ["active", "trialing"].includes(s.status) &&
    ["monthly", "annual"].includes(terms.data?.payment_type || "")
  ) {
    const sub = await getStripe().subscriptions.retrieve(
      s.stripe_subscription_id,
      undefined,
      stripeOptions,
    );
    const item = sub.items.data[0];
    originalScheduleId = idOf(sub.schedule);
    priceEditable = Boolean(
      item &&
        sub.items.data.length === 1 &&
        item.quantity === 1 &&
        item.price.currency === "cad" &&
        item.price.unit_amount === amount &&
        item.price.id === s.stripe_price_id &&
        idOf(sub.customer) === s.stripe_customer_id &&
        ["active", "trialing"].includes(sub.status) &&
        !sub.cancel_at_period_end &&
        !sub.pause_collection &&
        !sub.pending_update &&
        !sub.discounts.length &&
        !sub.automatic_tax.enabled &&
        !item.tax_rates?.length,
    );
    renewalAt = item?.current_period_end
      ? new Date(item.current_period_end * 1000).toISOString()
      : null;
    if (
      !item?.price.recurring ||
      !["month", "year"].includes(item.price.recurring.interval) ||
      (terms.data?.payment_type === "monthly" &&
        item.price.recurring.interval !== "month") ||
      (terms.data?.payment_type === "annual" &&
        item.price.recurring.interval !== "year") ||
      (sub.cancel_at && !originalScheduleId)
    )
      priceEditable = false;
    if (
      sub.cancel_at &&
      renewalAt &&
      sub.cancel_at <= Date.parse(renewalAt) / 1000
    )
      priceEditable = false;
    if ((s.parent_profile_id ?? studentId) !== recipient) priceEditable = false;
    if (priceEditable && originalScheduleId && renewalAt) {
      const schedule = await getStripe().subscriptionSchedules.retrieve(
        originalScheduleId,
        undefined,
        stripeOptions,
      );
      try {
        reviewedSchedulePhases(
          schedule,
          sub,
          Date.parse(renewalAt) / 1000,
          item.price.id,
          "preview",
        );
      } catch {
        priceEditable = false;
      }
    }
  }
  const details: ChangeDetails = {
    snapshot,
    programTitle: p.title,
    studentName: student.data.full_name || "Student",
    timeZone: p.schedule_timezone || "UTC",
    fromNames: tracks.data
      .filter((t) => currentTracks.includes(t.id))
      .map((t) => t.name),
    toNames: [],
    oldAmountCents: amount,
    amountCents: amount,
    paymentType: terms.data?.payment_type || (!p.is_paid ? "free" : "manual"),
    priceChanged: false,
    requiresAcceptance: false,
    renewalAt,
    stripeAccountId: shouldUseStripeConnect()
      ? mosque.data.stripe_account_id
      : null,
    originalScheduleId,
  };
  return {
    program: p,
    enrollment: e,
    tracks: tracks.data,
    student: student.data,
    recipient,
    details,
    currentTracks,
    priceEditable,
    mosque: mosque.data,
  };
}

async function patchChange(db: DB, id: string, patch: Record<string, unknown>) {
  const r = await db
    .from("program_track_switch_requests")
    .update(patch as never)
    .eq("id", id);
  if (r.error) throw Error(r.error.message);
}
export async function notifyScheduleChange(db: DB, c: ScheduleChange) {
  const p = await db
    .from("programs")
    .select("mosque_id")
    .eq("id", c.program_id)
    .single();
  if (p.error) throw p.error;
  const mosque = await db
    .from("mosques")
    .select("slug")
    .eq("id", p.data.mosque_id)
    .single();
  if (mosque.error) throw mosque.error;
  const pending = c.status === "awaiting_acceptance",
    d = c.change_details,
    path = `/portal/schedule-changes/${c.id}`;
  const title = pending
    ? d.transitionMonth
      ? "Confirm your new schedule"
      : "Schedule change to review"
    : d.attendanceAppliedAt && ["scheduled", "applied"].includes(c.status)
      ? "Both-day attendance confirmed"
      : c.status === "cancelled" && d.attendanceAppliedAt
        ? "Future tuition change cancelled"
        : c.status === "applied"
          ? "Schedule changed"
          : c.status === "review"
            ? "Schedule change needs review"
            : c.status === "cancelled"
              ? "Schedule change cancelled"
              : c.status === "declined"
                ? "Schedule change declined"
                : "Schedule change scheduled";
  const unchanged = ["cancelled", "declined"].includes(c.status);
  const tuition = new Intl.NumberFormat("en-CA", {
    style: "currency",
    currency: "CAD",
  }).format((unchanged ? d.oldAmountCents : d.amountCents) / 100);
  let timing = `Starts ${new Date(c.effective_at).toLocaleDateString("en-CA", { timeZone: d.timeZone })}.`;
  if (d.attendanceOnAcceptance) {
    if (pending)
      timing =
        "Both-day attendance starts immediately when you confirm. The new price starts on the next first of the month after confirmation; no extra current-month payment.";
    else if (c.status === "declined")
      timing =
        "Your decision is recorded. The current arrangement is unchanged. Contact the class team to confirm your last class and final billing.";
    else if (c.status === "cancelled")
      timing = d.attendanceAppliedAt
        ? "The future price change was cancelled. Both-day attendance stays active and the current subscription price continues."
        : "The request was cancelled. Your current arrangement is unchanged.";
    else if (d.attendanceAppliedAt)
      timing = `Both-day attendance is active. ${d.priceChanged ? `New tuition starts ${new Date(c.effective_at).toLocaleDateString("en-CA", { timeZone: d.timeZone })}.` : "Monthly tuition is unchanged."}`;
    else
      timing =
        "Your confirmation is being completed. The class team will review any outstanding setup issue.";
  }
  const notice = pending && d.transitionMonth ? transitionEmailNotice({ studentName: d.studentName, programTitle: d.programTitle, toNames: d.toNames, amountCents: d.amountCents, paymentType: d.paymentType, acceptBefore: d.acceptBefore || c.effective_at, timeZone: d.timeZone, contact: madrasaSupport }) : null;
  const delivery = await sendProfileNotificationEmails(db, [c.recipient_profile_id], {
    eventKey: `schedule-change:${c.id}:${c.status}`,
    category: "applications",
    subject: notice?.subject ?? `${title} · ${d.studentName} · ${d.programTitle}`,
    title: notice?.title ?? title,
    preview: notice?.preview,
    content: notice?.content,
    replyTo: notice ? madrasaSupport.email : undefined,
    message: notice?.message ?? `${d.studentName} · ${d.programTitle}\n${d.fromNames.join(", ")} → ${d.toNames.join(", ")}\n${tuition}${d.paymentType === "monthly" ? "/month" : d.paymentType === "annual" ? "/year" : ""}. ${timing}${d.transitionMonth && pending ? "\nThe teaching team requires the full weekly schedule to support steady progress and a consistent learning pace for the whole class." : ""}${pending ? `\nConfirm or decline before ${new Date(d.acceptBefore || c.effective_at).toLocaleString("en-CA", { timeZone: d.timeZone })}.` : ""}${d.transitionMonth ? `\nQuestions: ${madrasaSupport.email} · ${madrasaSupport.phoneLabel}.` : ""}`,
    action: {
      label: pending
        ? d.transitionMonth
          ? "Review your options"
          : "Review change"
        : "View change",
      href: getTenantAppUrl(mosque.data.slug, path),
    },
  });
  if (delivery?.failed) throw Error("The schedule email could not be sent. Its notification remains queued for retry.");
  await sendPushNotification(db, {
    recipientProfileIds: [c.recipient_profile_id],
    title: notice?.pushTitle ?? title,
    body: notice?.pushBody ?? `${d.studentName} · ${d.programTitle}`,
    url: `/m/${mosque.data.slug}${path}`,
    category: "applications",
    tag: `schedule-change:${c.id}`,
  });
  await patchChange(db, c.id, {
    notifications_sent_at: new Date().toISOString(),
  });
}

/** One clarification per existing transition proposal; no new offer or push. */
export async function sendTransitionClarification(db: DB, programId: string, changeId: string, actorId: string | null = null) {
  const r = await db.from("program_track_switch_requests").select("*").eq("id", changeId).eq("program_id", programId).single();
  if (r.error) throw Error("The schedule proposal could not be checked.");
  const c = r.data as unknown as ScheduleChange;
  const deadline = Date.parse(c.change_details?.acceptBefore || "");
  if (c.status !== "awaiting_acceptance" || !c.change_details?.attendanceOnAcceptance || !c.change_details.transitionDeadlineMonth || !Number.isFinite(deadline) || deadline <= Date.now()) return { state: "skipped", reason: "Already answered or no longer available." };
  const previous = await db.from("program_finance_audit_events").select("id").eq("program_id", programId).eq("student_profile_id", c.student_profile_id).eq("event_type", "schedule_transition_clarification_sent").contains("metadata", { changeId }).limit(1);
  if (previous.error) throw Error("Previous clarification delivery could not be checked.");
  if (previous.data.length) return { state: "skipped", reason: "Clarification already sent." };
  const p = await db.from("programs").select("mosque_id").eq("id", programId).single();
  if (p.error) throw Error("Class details could not be checked.");
  const mosque = await db.from("mosques").select("slug").eq("id", p.data.mosque_id).single();
  if (mosque.error) throw Error("Masjid details could not be checked.");
  if (c.recipient_profile_id !== c.student_profile_id) {
    const link = await db.from("parent_child_links").select("id").eq("mosque_id", p.data.mosque_id).eq("parent_profile_id", c.recipient_profile_id).eq("child_profile_id", c.student_profile_id).limit(1);
    if (link.error || !link.data?.length) return { state: "skipped", reason: "Parent link needs review." };
  }
  const d = c.change_details;
  const notice = transitionEmailNotice({ studentName: d.studentName, programTitle: d.programTitle, toNames: d.toNames, amountCents: d.amountCents, paymentType: d.paymentType, acceptBefore: d.acceptBefore!, timeZone: d.timeZone, contact: madrasaSupport });
  const introduction = "We’re following up to explain the attendance change more clearly. This is the same request sent earlier; your reply will be recorded through the same link. If you’ve already responded, no further action is needed.";
  const latest = await db.from("program_track_switch_requests").select("status").eq("id", changeId).eq("program_id", programId).single();
  if (latest.error) throw Error("The current response could not be checked.");
  if (latest.data.status !== "awaiting_acceptance") return { state: "skipped", reason: "Family has now responded." };
  const delivery = await sendProfileNotificationEmails(db, [c.recipient_profile_id], {
    eventKey: `schedule-change:${changeId}:clarification-v1`,
    category: "applications",
    subject: `${d.programTitle} attendance change — clarification · ${d.studentName}`,
    title: notice.title,
    message: notice.message.replace("Assalamu alaikum,\n\n", `Assalamu alaikum,\n\n${introduction}\n\n`),
    content: [notice.content[0], { type: "paragraph", text: introduction }, ...notice.content.slice(1)],
    preview: `A clearer explanation of the attendance change for ${d.studentName}. Please review your options.`,
    replyTo: madrasaSupport.email,
    action: { label: "Review your options", href: getTenantAppUrl(mosque.data.slug, `/portal/schedule-changes/${changeId}`) },
  });
  if (delivery.failed) throw Error("Clarification email was not confirmed sent; retry with the same proposal.");
  if (!delivery.sent) return { state: "skipped", reason: delivery.reasons.join("; ") || "No eligible email recipient." };
  const audit = await db.from("program_finance_audit_events").insert({ program_id: programId, student_profile_id: c.student_profile_id, actor_profile_id: actorId, event_type: "schedule_transition_clarification_sent", summary: "Attendance policy clarification emailed. Existing proposal unchanged.", metadata: { changeId, recipientProfileId: c.recipient_profile_id } });
  if (audit.error) throw Error("Email sent; delivery audit could not be saved. Retry safely with the same proposal.");
  return { state: "sent", sent: delivery.sent };
}

/** Only reconstruct the simple, flat-price schedules this app owns. Never
 * flatten an externally configured discount, tax, or multi-item phase. */
export function reviewedSchedulePhases(
  schedule: Stripe.SubscriptionSchedule,
  subscription: Stripe.Subscription,
  at: number,
  price: string,
  changeId: string,
) {
  const remaining = schedule.phases.filter(
    (p) => p.end_date > Math.floor(Date.now() / 1000),
  );
  if (remaining.length !== 1)
    throw Error(
      "An existing multi-phase payment plan needs review before its price can change.",
    );
  const phase = remaining[0],
    item = phase.items[0];
  if (
    phase.items.length !== 1 ||
    !item ||
    item.quantity !== 1 ||
    phase.discounts.length ||
    phase.default_tax_rates?.length ||
    phase.add_invoice_items.length ||
    phase.application_fee_percent ||
    phase.billing_thresholds ||
    phase.transfer_data ||
    phase.invoice_settings ||
    phase.automatic_tax?.enabled ||
    (phase.collection_method &&
      phase.collection_method !== "charge_automatically")
  )
    throw Error("This payment plan has additional settings that need review.");
  if (phase.end_date <= at && schedule.end_behavior === "cancel")
    throw Error("This plan ends before the requested price change.");
  const oldPrice = idOf(item.price)!;
  const common = {
    proration_behavior: "none" as const,
    collection_method: "charge_automatically" as const,
    ...(phase.default_payment_method
      ? { default_payment_method: idOf(phase.default_payment_method)! }
      : {}),
    ...(phase.on_behalf_of ? { on_behalf_of: idOf(phase.on_behalf_of)! } : {}),
  };
  const current = {
    ...common,
    start_date: phase.start_date,
    end_date: at,
    items: [{ price: oldPrice, quantity: 1 }],
    metadata: subscription.metadata,
    ...(subscription.trial_end &&
    subscription.trial_end > Math.floor(Date.now() / 1000)
      ? { trial_end: subscription.trial_end }
      : {}),
  };
  const next = {
    ...common,
    start_date: at,
    items: [{ price, quantity: 1 }],
    metadata: {
      ...subscription.metadata,
      payment_terms_id: changeId,
      schedule_change_id: changeId,
    },
    ...(schedule.end_behavior === "cancel"
      ? { end_date: phase.end_date }
      : {
          duration: {
            interval: subscription.items.data[0].price.recurring!.interval,
            interval_count:
              subscription.items.data[0].price.recurring!.interval_count,
          },
        }),
  };
  return [current, next];
}

export async function maintainScheduleChanges(db: DB) {
  const now = new Date().toISOString(),
    started = Date.now();
  const results = await Promise.all([
    db
      .from("program_track_switch_requests")
      .select("id")
      .in("status", ["processing", "cancelling"])
      .not("change_details", "is", null)
      .or(`lease_until.is.null,lease_until.lt.${now}`)
      .order("requested_at")
      .limit(2),
    db
      .from("program_track_switch_requests")
      .select("id")
      .eq("status", "scheduled")
      .lte("effective_at", now)
      .or(`lease_until.is.null,lease_until.lt.${now}`)
      .order("effective_at")
      .limit(2),
    db
      .from("program_track_switch_requests")
      .select("id")
      .not("change_details", "is", null)
      .is("notifications_sent_at", null)
      .not("status", "in", "(processing,cancelling)")
      .order("requested_at")
      .limit(2),
  ]);
  if (results.some((r) => r.error))
    throw Error("Schedule-change maintenance could not read its queue.");
  const ids = [
    ...new Set(results.flatMap((r) => (r.data || []).map((c) => c.id))),
  ];
  for (const id of ids) {
    if (Date.now() - started > 10000) break;
    try {
      await processScheduleChange(db, id);
    } catch {
      /* Durable error remains visible to the teacher; other students must still progress. */
    }
    const r = await db
      .from("program_track_switch_requests")
      .select("*")
      .eq("id", id)
      .single();
    if (
      !r.error &&
      r.data.change_details &&
      !r.data.notifications_sent_at &&
      !["processing", "cancelling"].includes(r.data.status)
    )
      await notifyScheduleChange(db, r.data as unknown as ScheduleChange);
  }
}

export async function processScheduleChange(db: DB, id: string) {
  const c = await scheduleRPC<ScheduleChange | null>(
    db,
    "claim_schedule_change",
    { p_id: id },
  );
  if (!c) return;
  let d = c.change_details;
  const options: Stripe.RequestOptions = {
    timeout: 8000,
    maxNetworkRetries: 0,
    ...(shouldUseStripeConnect() && d.stripeAccountId
      ? { stripeAccount: d.stripeAccountId }
      : {}),
  };
  try {
    if (d.attendanceOnAcceptance) {
      const ready = await scheduleRPC<number>(
        db,
        "immediate_transition_ready",
        {},
      );
      if (ready !== 1)
        throw Error(
          "The attendance transition update needs review before proceeding.",
        );
    }
    if (d.priceChanged && shouldUseStripeConnect() && !d.stripeAccountId)
      throw Error("The billing account needs review.");
    if (c.status === "cancelling") {
      if (d.priceChanged) {
        const stripe = getStripe(),
          sub = await stripe.subscriptions.retrieve(
            String(d.snapshot.subscriptionId),
            undefined,
            options,
          );
        if (
          sub.items.data[0]?.price.id === d.newPriceId ||
          (d.configured && Date.parse(c.effective_at) <= Date.now())
        )
          throw Error(
            "The price change has started. Review the active arrangement before cancelling.",
          );
        let scheduleId = d.scheduleId;
        if (!scheduleId && !d.originalScheduleId) {
          const s = await stripe.subscriptionSchedules.create(
            { from_subscription: sub.id },
            { ...options, idempotencyKey: `schedule-change:${id}:attach` },
          );
          scheduleId = s.id;
        }
        if (d.originalScheduleId && d.originalSchedule) {
          const original =
            d.originalSchedule as unknown as Stripe.SubscriptionSchedule;
          const phase = original.phases.filter(
            (p) => p.end_date > Math.floor(Date.now() / 1000),
          )[0];
          if (!phase)
            throw Error(
              "The previous payment plan changed. Review before cancelling.",
            );
          await stripe.subscriptionSchedules.update(
            d.originalScheduleId,
            {
              end_behavior: original.end_behavior,
              proration_behavior: "none",
              phases: [
                {
                  start_date: phase.start_date,
                  end_date: phase.end_date,
                  items: phase.items.map((i) => ({
                    price: idOf(i.price)!,
                    quantity: i.quantity ?? 1,
                  })),
                  metadata: phase.metadata || {},
                  proration_behavior: "none",
                  ...(phase.default_payment_method
                    ? {
                        default_payment_method: idOf(
                          phase.default_payment_method,
                        )!,
                      }
                    : {}),
                  ...(phase.on_behalf_of
                    ? { on_behalf_of: idOf(phase.on_behalf_of)! }
                    : {}),
                  ...(phase.trial_end && phase.trial_end > Date.now() / 1000
                    ? { trial_end: phase.trial_end }
                    : {}),
                },
              ],
            },
            { ...options, idempotencyKey: `schedule-change:${id}:restore` },
          );
        } else if (scheduleId) {
          const schedule = await stripe.subscriptionSchedules.retrieve(
            scheduleId,
            undefined,
            options,
          );
          if (schedule.status === "active" || schedule.status === "not_started")
            await stripe.subscriptionSchedules.release(
              scheduleId,
              {},
              { ...options, idempotencyKey: `schedule-change:${id}:release` },
            );
        }
      }
      await patchChange(db, id, {
        status: "cancelled",
        lease_until: null,
        notifications_sent_at: null,
      });
      return;
    }
    if (d.priceChanged) {
      const stripe = getStripe();
      let sub = await stripe.subscriptions.retrieve(
        String(d.snapshot.subscriptionId),
        undefined,
        options,
      );
      if (!d.configured) {
        if (d.attendanceOnAcceptance) {
          const renewal = sub.items.data[0]?.current_period_end;
          const quote = immediateTransitionQuote(
            d.transitionDeadlineMonth!,
            d.timeZone,
            renewal ? new Date(renewal * 1000).toISOString() : null,
            Date.parse(c.decided_at || c.requested_at),
          );
          if (
            !renewal ||
            Date.parse(quote.billingStartsAt) !== Date.parse(c.effective_at)
          )
            throw Error(
              "The subscription renewal changed. Review the accepted billing date.",
            );
        }
        if (Date.parse(c.effective_at) < Date.now() + 60_000)
          throw Error(
            "The start date is too close or has passed. Review the change before applying it.",
          );
        if (
          sub.items.data[0]?.price.id !== d.snapshot.priceId ||
          sub.items.data.length !== 1 ||
          sub.cancel_at_period_end ||
          sub.pause_collection ||
          sub.pending_update ||
          !["active", "trialing"].includes(sub.status)
        )
          throw Error(
            "The payment arrangement changed. Review the proposed change.",
          );
        if (
          d.originalScheduleId &&
          idOf(sub.schedule) !== d.originalScheduleId
        ) {
          // A message may be confirmed after an old calendar-alignment schedule
          // has naturally released the same subscription. Do not treat that
          // normal renewal as a new, conflicting payment plan.
          const previous =
            d.attendanceOnAcceptance && !idOf(sub.schedule)
              ? await stripe.subscriptionSchedules.retrieve(
                  d.originalScheduleId,
                  undefined,
                  options,
                )
              : null;
          if (
            !previous ||
            !["completed", "released"].includes(previous.status) ||
            previous.end_behavior !== "release" ||
            (idOf(previous.subscription) !== sub.id &&
              idOf(previous.released_subscription) !== sub.id)
          )
            throw Error(
              "The existing payment schedule changed and needs review.",
            );
          d = {
            ...d,
            finishedOriginalScheduleId: d.originalScheduleId,
            originalScheduleId: null,
            originalSchedule: undefined,
          };
          await patchChange(db, id, { change_details: d });
        }
        if (
          !d.originalScheduleId &&
          d.scheduleId &&
          idOf(sub.schedule) !== d.scheduleId
        )
          throw Error("The payment schedule changed and needs review.");
        if (d.originalScheduleId && !d.originalSchedule) {
          const original = await stripe.subscriptionSchedules.retrieve(
            d.originalScheduleId,
            undefined,
            options,
          );
          d = {
            ...d,
            originalSchedule: JSON.parse(JSON.stringify(original)) as Json,
          };
          await patchChange(db, id, { change_details: d });
        }
        const price = await stripe.prices.create(
          {
            product: idOf(sub.items.data[0].price.product)!,
            currency: "cad",
            unit_amount: d.amountCents,
            recurring: {
              interval: sub.items.data[0].price.recurring!.interval,
              interval_count: sub.items.data[0].price.recurring!.interval_count,
            },
            metadata: { schedule_change_id: id },
          },
          { ...options, idempotencyKey: `schedule-change:${id}:price` },
        );
        const schedule = d.originalScheduleId
          ? await stripe.subscriptionSchedules.retrieve(
              d.originalScheduleId,
              undefined,
              options,
            )
          : await stripe.subscriptionSchedules.create(
              { from_subscription: sub.id },
              { ...options, idempotencyKey: `schedule-change:${id}:attach` },
            );
        d = { ...d, scheduleId: schedule.id, newPriceId: price.id };
        await patchChange(db, id, { change_details: d });
        await stripe.subscriptionSchedules.update(
          schedule.id,
          {
            end_behavior: schedule.end_behavior,
            proration_behavior: "none",
            phases: reviewedSchedulePhases(
              schedule,
              sub,
              Date.parse(c.effective_at) / 1000,
              price.id,
              id,
            ),
          },
          { ...options, idempotencyKey: `schedule-change:${id}:configure` },
        );
        d = { ...d, configured: true };
        await patchChange(db, id, {
          change_details: d,
          status: d.attendanceOnAcceptance ? "processing" : "scheduled",
        });
      }
      if (d.attendanceOnAcceptance && !d.attendanceAppliedAt) {
        d = await scheduleRPC<ChangeDetails>(
          db,
          "apply_transition_attendance",
          { p_id: id },
        );
      }
      if (Date.parse(c.effective_at) <= Date.now()) {
        sub = await stripe.subscriptions.retrieve(sub.id, undefined, options);
        if (
          sub.items.data[0]?.price.id !== d.newPriceId ||
          sub.metadata.schedule_change_id !== id ||
          sub.metadata.payment_terms_id !== id ||
          !["active", "trialing", "past_due", "unpaid"].includes(sub.status)
        )
          throw Error(
            "Stripe has not confirmed the scheduled price. Review the payment plan.",
          );
        await scheduleRPC(db, "apply_schedule_change", {
          p_id: id,
          p_verified_price: d.newPriceId,
        });
      } else await patchChange(db, id, { status: "scheduled" });
    } else if (d.attendanceOnAcceptance) {
      d = await scheduleRPC<ChangeDetails>(db, "apply_transition_attendance", {
        p_id: id,
      });
    } else if (Date.parse(c.effective_at) <= Date.now())
      await scheduleRPC(db, "apply_schedule_change", { p_id: id });
    else await patchChange(db, id, { status: "scheduled" });
    await patchChange(db, id, { lease_until: null });
  } catch (error) {
    // Keep unfinished provider operations retryable. Deterministic validation
    // errors require review; network/unknown errors retain the durable operation.
    const message =
      error instanceof Error
        ? error.message
        : "The change could not be checked.";
    const review =
      /review|ends before|additional settings|multi-phase|start date|not confirmed/i.test(
        message,
      );
    await patchChange(db, id, {
      ...(review
        ? { status: "review" }
        : d.attendanceOnAcceptance &&
            !d.attendanceAppliedAt &&
            c.status !== "cancelling"
          ? { status: "processing" }
          : {}),
      change_details: { ...d, error: message, errorAt: new Date().toISOString() },
      lease_until: review
        ? null
        : new Date(Date.now() + 5 * 60_000).toISOString(),
    });
    throw error;
  }
}
