import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { requireProgramEnrollmentAccess } from "@/lib/programs/auth";
import { requireProgramFinanceAccess } from "@/lib/finance/auth";
import {
  scheduleChangePreview,
  scheduleRPC,
  processScheduleChange,
  notifyScheduleChange,
  type ScheduleChange,
} from "@/lib/programs/schedule-changes";
import {
  validateScheduleSelection,
  scheduleChangeTiming,
  liveScheduleChangeStates,
} from "@/lib/programs/schedule-change-policy";
import { logServerError } from "@/lib/monitoring/log-error";
import {
  admissionTracks,
  isSectionTransition,
  immediateTransitionQuote,
} from "@/lib/programs/section-transition";
import { madrasaSupport } from "@/lib/help/contact";
export const runtime = "nodejs";
export const maxDuration = 60;
const headers = { "Cache-Control": "private, no-store" };
const uuid = (s: unknown): s is string =>
  typeof s === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
async function context(request: Request) {
  const db = createSupabaseServiceClient();
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!token) throw Error("Sign in required.");
  const r = await db.auth.getUser(token);
  if (r.error || !r.data.user) throw Error("Sign in required.");
  return { db, user: r.data.user };
}
async function teacher(
  db: ReturnType<typeof createSupabaseServiceClient>,
  programId: string,
  userId: string,
) {
  const access = await requireProgramEnrollmentAccess(db, programId, userId);
  if (!access.ok) throw Error(access.error);
  const p = await db
    .from("programs")
    .select("is_paid")
    .eq("id", programId)
    .single();
  if (p.error) throw Error("Class could not be checked.");
  if (p.data.is_paid) {
    const f = await requireProgramFinanceAccess(db, programId, userId);
    if (!f.ok) throw Error(f.error);
  }
}
async function family(
  db: ReturnType<typeof createSupabaseServiceClient>,
  c: ScheduleChange,
  userId: string,
  slug?: string | null,
) {
  if (c.recipient_profile_id !== userId)
    throw Error("This change is not addressed to you.");
  if (slug) {
    const [program, mosque] = await Promise.all([
      db.from("programs").select("mosque_id").eq("id", c.program_id).single(),
      db.from("mosques").select("id").eq("slug", slug).single(),
    ]);
    if (
      program.error ||
      mosque.error ||
      program.data.mosque_id !== mosque.data.id
    )
      throw Error("This change belongs to another masjid.");
  }
  if (userId !== c.student_profile_id) {
    const p = await db
      .from("programs")
      .select("mosque_id")
      .eq("id", c.program_id)
      .single();
    if (p.error) throw p.error;
    const link = await db
      .from("parent_child_links")
      .select("id")
      .eq("mosque_id", p.data.mosque_id)
      .eq("parent_profile_id", userId)
      .eq("child_profile_id", c.student_profile_id)
      .maybeSingle();
    if (link.error || !link.data)
      throw Error("The parent relationship changed. Contact the teacher.");
  }
}
function display(c: ScheduleChange, staff = false) {
  const d = c.change_details;
  let billingStartsAt = c.effective_at;
  if (d.attendanceOnAcceptance && c.status === "awaiting_acceptance") {
    try {
      billingStartsAt = immediateTransitionQuote(
        d.transitionDeadlineMonth!,
        d.timeZone,
        d.priceChanged ? d.renewalAt : null,
      ).billingStartsAt;
    } catch {
      /* Expired requests remain readable, with confirmation disabled. */
    }
  }
  return {
    id: c.id,
    status: c.status,
    programId: c.program_id,
    studentId: c.student_profile_id,
    effectiveAt: c.effective_at,
    billingStartsAt,
    attendanceOnAcceptance: d.attendanceOnAcceptance ?? false,
    attendanceAppliedAt: d.attendanceAppliedAt ?? null,
    programTitle: d.programTitle,
    studentName: d.studentName,
    fromNames: d.fromNames,
    toNames: d.toNames,
    oldAmountCents: d.oldAmountCents,
    amountCents: d.amountCents,
    paymentType: d.paymentType,
    priceChanged: d.priceChanged,
    transitionMonth: d.transitionMonth ?? null,
    transitionDeadlineMonth: d.transitionDeadlineMonth ?? null,
    acceptBefore: d.acceptBefore ?? c.effective_at,
    contact: d.transitionMonth ? madrasaSupport : null,
    timeZone: d.timeZone,
    error:
      c.status === "review"
        ? staff
          ? d.error || "The payment arrangement needs review."
          : "The teacher needs to review this change."
        : null,
  };
}
export async function GET(request: Request) {
  try {
    const { db, user } = await context(request),
      url = new URL(request.url),
      id = url.searchParams.get("id"),
      programId = url.searchParams.get("programId"),
      studentId = url.searchParams.get("studentId");
    if (id) {
      if (!uuid(id)) throw Error("Invalid change.");
      const r = await db
        .from("program_track_switch_requests")
        .select("*")
        .eq("id", id)
        .single();
      if (r.error || !r.data.change_details)
        throw Error("Schedule change not found.");
      const c = r.data as unknown as ScheduleChange;
      await family(db, c, user.id, url.searchParams.get("slug"));
      return Response.json({ change: display(c) }, { headers });
    }
    if (programId && studentId) {
      if (!uuid(programId) || !uuid(studentId))
        throw Error("Invalid class or student.");
      await teacher(db, programId, user.id);
      const requestedId = url.searchParams.get("changeId");
      if (requestedId) {
        if (!uuid(requestedId)) throw Error("Invalid change.");
        const specific = await db
          .from("program_track_switch_requests")
          .select("*")
          .eq("id", requestedId)
          .eq("program_id", programId)
          .eq("student_profile_id", studentId)
          .single();
        if (specific.error) throw Error("Schedule change not found.");
        if (specific.data.change_details)
          return Response.json(
            {
              pending: display(
                specific.data as unknown as ScheduleChange,
                true,
              ),
            },
            { headers },
          );
      }
      const pending = await db
        .from("program_track_switch_requests")
        .select("*")
        .eq("program_id", programId)
        .eq("student_profile_id", studentId)
        .not("change_details", "is", null)
        .in("status", liveScheduleChangeStates)
        .maybeSingle();
      if (pending.error) throw pending.error;
      if (pending.data)
        return Response.json(
          { pending: display(pending.data as unknown as ScheduleChange, true) },
          { headers },
        );
      const p = await scheduleChangePreview(db, programId, studentId);
      return Response.json(
        {
          preview: {
            enrollmentId: p.enrollment.id,
            tracks: admissionTracks(p.program, p.tracks).map((t) => ({
              id: t.id,
              name: t.name,
            })),
            currentTracks: p.currentTracks,
            amountCents: p.details.oldAmountCents,
            priceEditable: p.priceEditable,
            renewalAt: p.details.renewalAt,
            timeZone: p.details.timeZone,
            paymentType: p.details.paymentType,
            snapshot: p.details.snapshot,
            transitionMonth: isSectionTransition(
              p.program,
              p.currentTracks,
              p.program.required_program_track_id
                ? [p.program.required_program_track_id]
                : [],
            )
              ? p.program.track_transition_month
              : null,
            transitionPriceCents:
              p.program.track_transition_price_cents ?? null,
            billingStartsAt: isSectionTransition(
              p.program,
              p.currentTracks,
              p.program.required_program_track_id
                ? [p.program.required_program_track_id]
                : [],
            )
              ? immediateTransitionQuote(
                  p.program.track_transition_month!,
                  p.details.timeZone,
                  p.details.renewalAt,
                ).billingStartsAt
              : null,
          },
        },
        { headers },
      );
    }
    const slug = url.searchParams.get("slug");
    if (!slug) throw Error("Missing masjid.");
    const mosque = await db
      .from("mosques")
      .select("id")
      .eq("slug", slug)
      .single();
    if (mosque.error) throw Error("Masjid not found.");
    const rows = await db
      .from("program_track_switch_requests")
      .select("*")
      .eq("recipient_profile_id", user.id)
      .in("status", [
        "awaiting_acceptance",
        "scheduled",
        "processing",
        "review",
      ])
      .not("change_details", "is", null)
      .order("requested_at", { ascending: false })
      .limit(50);
    if (rows.error) throw rows.error;
    const changes = [];
    for (const row of rows.data) {
      const c = row as unknown as ScheduleChange;
      const p = await db
        .from("programs")
        .select("mosque_id")
        .eq("id", c.program_id)
        .single();
      if (p.error || p.data.mosque_id !== mosque.data.id) continue;
      try {
        await family(db, c, user.id);
        changes.push(display(c));
      } catch {
        continue;
      }
    }
    return Response.json({ changes }, { headers });
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Could not load schedule changes.",
      },
      { status: 409, headers },
    );
  }
}

export async function POST(request: Request) {
  let db: ReturnType<typeof createSupabaseServiceClient> | undefined;
  try {
    const ctx = await context(request);
    db = ctx.db;
    const user = ctx.user,
      body = await request.json();
    if (["accept", "decline", "cancel", "retry"].includes(body.action)) {
      if (!uuid(body.id)) throw Error("Invalid change.");
      const r = await db
        .from("program_track_switch_requests")
        .select("*")
        .eq("id", body.id)
        .single();
      if (r.error || !r.data.change_details) throw Error("Change not found.");
      const c = r.data as unknown as ScheduleChange;
      if (["cancel", "retry"].includes(body.action))
        await teacher(db, c.program_id, user.id);
      else
        await family(
          db,
          c,
          user.id,
          typeof body.slug === "string" ? body.slug : null,
        );
      if (
        body.action === "accept" &&
        c.change_details.attendanceOnAcceptance &&
        c.status === "awaiting_acceptance"
      ) {
        const d = c.change_details;
        const quote = immediateTransitionQuote(
          d.transitionDeadlineMonth!,
          d.timeZone,
          d.priceChanged ? d.renewalAt : null,
        );
        if (
          typeof body.billingStartsAt !== "string" ||
          Date.parse(body.billingStartsAt) !== Date.parse(quote.billingStartsAt)
        )
          throw Error(
            "The billing date changed. Reload the terms and review the new date before confirming.",
          );
        await scheduleRPC(db, "accept_immediate_transition", {
          p_id: c.id,
          p_actor: user.id,
          p_billing_at: quote.billingStartsAt,
        });
      } else
        await scheduleRPC(db, "respond_schedule_change", {
          p_id: c.id,
          p_actor: user.id,
          p_action: body.action,
        });
      if (body.action !== "decline") await processScheduleChange(db, c.id);
      const updated = await db
        .from("program_track_switch_requests")
        .select("*")
        .eq("id", c.id)
        .single();
      if (updated.error) throw updated.error;
      return Response.json(
        {
          change: display(
            updated.data as unknown as ScheduleChange,
            ["cancel", "retry"].includes(body.action),
          ),
        },
        { headers },
      );
    }
    if (
      body.action !== "create" ||
      body.confirmed !== true ||
      !uuid(body.id) ||
      !uuid(body.programId) ||
      !uuid(body.studentId)
    )
      throw Error("Review the schedule change before confirming.");
    await teacher(db, body.programId, user.id);
    const previous = await db
      .from("program_track_switch_requests")
      .select("*")
      .eq("id", body.id)
      .maybeSingle();
    if (previous.error) throw previous.error;
    let c: ScheduleChange;
    if (previous.data?.change_details) {
      if (
        previous.data.program_id !== body.programId ||
        previous.data.student_profile_id !== body.studentId ||
        previous.data.requested_by !== user.id
      )
        throw Error("This operation belongs to another change.");
      c = previous.data as unknown as ScheduleChange;
    } else {
      const p = await scheduleChangePreview(db, body.programId, body.studentId);
      if (JSON.stringify(body.snapshot) !== JSON.stringify(p.details.snapshot))
        throw Error("The enrollment changed. Close and review it again.");
      if (
        !Array.isArray(body.trackIds) ||
        body.trackIds.some((id: unknown) => !uuid(id))
      )
        throw Error("Choose valid sections.");
      validateScheduleSelection(p.program, p.tracks, body.trackIds, p.student);
      if (
        p.program.required_program_track_id &&
        (body.trackIds.length !== 1 ||
          body.trackIds[0] !== p.program.required_program_track_id)
      )
        throw Error("Choose the current required schedule.");
      if (
        !Number.isSafeInteger(body.amountCents) ||
        body.amountCents < 0 ||
        body.amountCents > 1_000_000
      )
        throw Error("Enter a valid tuition amount.");
      const priceChanged = body.amountCents !== p.details.oldAmountCents;
      if (
        priceChanged &&
        (!p.priceEditable || body.amountCents < 50 || !p.details.renewalAt)
      )
        throw Error(
          "This payment arrangement needs individual review. You can change the schedule while keeping the current price.",
        );
      if (
        !priceChanged &&
        [...body.trackIds].sort().join() === [...p.currentTracks].sort().join()
      )
        throw Error("Choose a different schedule or price.");
      const transition = isSectionTransition(
        p.program,
        p.currentTracks,
        body.trackIds,
      );
      if (
        transition &&
        (await scheduleRPC<number>(db, "immediate_transition_ready", {})) !== 1
      )
        throw Error(
          "The transition database update is required before sending requests.",
        );
      const requiresAcceptance =
        transition || body.amountCents > p.details.oldAmountCents;
      const start = transition
        ? immediateTransitionQuote(
            p.program.track_transition_month!,
            p.details.timeZone,
            priceChanged ? p.details.renewalAt : null,
          )
        : null;
      const effectiveAt = scheduleChangeTiming(
        start
          ? start.billingStartsAt
          : priceChanged
            ? p.details.renewalAt!
            : body.effectiveAt === "now"
              ? new Date().toISOString()
              : String(body.effectiveAt),
        requiresAcceptance,
      );
      if (
        p.program.end_date &&
        new Date(effectiveAt).toLocaleDateString("en-CA", {
          timeZone: p.details.timeZone,
        }) > p.program.end_date.slice(0, 10)
      )
        throw Error("The change would start after this class ends.");
      const details = {
        ...p.details,
        priceChanged,
        requiresAcceptance,
        ...(start
          ? {
              transitionMonth: start.month,
              transitionDeadlineMonth: p.program.track_transition_month,
              acceptBefore: start.acceptBefore,
              attendanceOnAcceptance: true,
            }
          : {}),
        amountCents: body.amountCents,
        toNames: p.tracks
          .filter((t) => body.trackIds.includes(t.id))
          .map((t) => t.name),
      };
      c = await scheduleRPC<ScheduleChange>(
        db,
        "save_reviewed_schedule_change",
        {
          p_id: body.id,
          p_actor: user.id,
          p_enrollment: p.enrollment.id,
          p_tracks: body.trackIds,
          p_snapshot: p.details.snapshot,
          p_details: details,
          p_effective: effectiveAt,
          p_recipient: p.recipient,
        },
      );
    }
    if (["processing", "scheduled"].includes(c.status))
      await processScheduleChange(db, c.id);
    const latest = await db
      .from("program_track_switch_requests")
      .select("*")
      .eq("id", c.id)
      .single();
    if (latest.error) throw latest.error;
    c = latest.data as unknown as ScheduleChange;
    let warning: string | null = null;
    if (!c.notifications_sent_at)
      try {
        await notifyScheduleChange(db, c);
      } catch {
        warning =
          "Change saved. Email delivery could not be confirmed; the change remains visible in the app.";
      }
    return Response.json({ change: display(c, true), warning }, { headers });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Could not save the schedule change.";
    if (db)
      await logServerError(db, {
        source: "program.schedule-change",
        message,
        context: {},
      }).catch(() => {});
    return Response.json({ error: message }, { status: 409, headers });
  }
}
