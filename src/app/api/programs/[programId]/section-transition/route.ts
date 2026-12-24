import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { requireProgramManageAccess } from "@/lib/programs/auth";
import { requireProgramFinanceAccess } from "@/lib/finance/auth";
import { validBillingMonth } from "@/lib/finance/billing-month";

export const runtime = "nodejs";
export const maxDuration = 30;
const headers = { "Cache-Control": "private, no-store" };
const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
async function context(
  request: Request,
  params: Promise<{ programId: string }>,
) {
  const db = createSupabaseServiceClient(),
    { programId } = await params;
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!token) throw Error("Sign in required.");
  const auth = await db.auth.getUser(token);
  if (auth.error || !auth.data.user) throw Error("Sign in required.");
  const actor = auth.data.user.id;
  const access = await requireProgramManageAccess(db, programId, actor);
  if (!access.ok) throw Error(access.error);
  const program = await db
    .from("programs")
    .select("*")
    .eq("id", programId)
    .single();
  if (program.error) throw Error("Class could not be loaded.");
  if (program.data.is_paid) {
    const finance = await requireProgramFinanceAccess(db, programId, actor);
    if (!finance.ok) throw Error(finance.error);
  }
  return { db, actor, program: program.data };
}
const failure = (error: unknown) =>
  Response.json(
    {
      error:
        error instanceof Error
          ? error.message
          : "Could not load the schedule transition.",
    },
    { status: 409, headers },
  );

export async function GET(
  request: Request,
  { params }: { params: Promise<{ programId: string }> },
) {
  try {
    const { db, program } = await context(request, params);
    const [ready, tracks, enrollments, subscriptions, applications, changes] =
      await Promise.all([
        db.rpc("section_transition_ready" as never),
        db
          .from("program_tracks")
          .select("id,name,is_active")
          .eq("program_id", program.id)
          .order("sort_order"),
        db
          .from("enrollments")
          .select("id,student_profile_id,program_track_id")
          .eq("program_id", program.id)
          .eq("status", "active")
          .limit(1001),
        db
          .from("program_subscriptions")
          .select("student_profile_id,amount_cents")
          .eq("program_id", program.id)
          .limit(1001),
        db
          .from("enrollment_requests")
          .select(
            "id,student_profile_id,program_track_id,status,admission_completed_at",
          )
          .eq("program_id", program.id)
          .in("status", ["pending", "waitlisted", "approved"])
          .is("admission_completed_at", null)
          .limit(1001),
        db
          .from("program_track_switch_requests")
          .select(
            "id,student_profile_id,status,to_track_ids,change_details,effective_at,decided_at",
          )
          .eq("program_id", program.id)
          .not("change_details", "is", null)
          .order("requested_at", { ascending: false })
          .limit(1001),
      ]);
    if (
      [tracks, enrollments, subscriptions, applications, changes].some(
        (r) => r.error,
      )
    )
      throw Error("Transition records could not be fully loaded.");
    if (
      [enrollments, subscriptions, applications, changes].some(
        (r) => r.data!.length > 1000,
      )
    )
      throw Error(
        "This roster needs a larger transition review. No incomplete list is shown.",
      );
    const enrollmentIds = enrollments.data!.map((e) => e.id);
    const links = enrollmentIds.length
      ? await db
          .from("enrollment_tracks")
          .select("enrollment_id,program_track_id")
          .in("enrollment_id", enrollmentIds)
      : { data: [], error: null };
    if (links.error) throw Error("Current schedules could not be loaded.");
    const requestIds = applications.data!.map((r) => r.id);
    const requestLinks = requestIds.length
      ? await db
          .from("enrollment_request_tracks")
          .select("enrollment_request_id,program_track_id")
          .in("enrollment_request_id", requestIds)
      : { data: [], error: null };
    if (requestLinks.error)
      throw Error("Application schedules could not be loaded.");
    const ids = [
      ...new Set(
        [...enrollments.data!, ...applications.data!].map(
          (e) => e.student_profile_id,
        ),
      ),
    ];
    const profiles = ids.length
      ? await db.from("profiles").select("id,full_name").in("id", ids)
      : { data: [], error: null };
    if (profiles.error) throw Error("Student names could not be loaded.");
    const name = (id: string) =>
      profiles.data!.find((p) => p.id === id)?.full_name || "Student";
    const students = enrollments
      .data!.map((e) => {
        const trackIds = links
          .data!.filter((l) => l.enrollment_id === e.id)
          .map((l) => l.program_track_id);
        if (!trackIds.length && e.program_track_id)
          trackIds.push(e.program_track_id);
        const change = changes.data!.find(
          (c) =>
            c.student_profile_id === e.student_profile_id &&
            c.to_track_ids.length === 1 &&
            c.to_track_ids[0] === program.required_program_track_id &&
            ((c.change_details as { transitionDeadlineMonth?: string })
              ?.transitionDeadlineMonth ??
              (c.change_details as { transitionMonth?: string })
                ?.transitionMonth) === program.track_transition_month,
        );
        return {
          id: e.student_profile_id,
          name: name(e.student_profile_id),
          tracks: tracks
            .data!.filter((t) => trackIds.includes(t.id))
            .map((t) => t.name),
          alreadyInSection: Boolean(
            program.required_program_track_id &&
              trackIds.length === 1 &&
              trackIds[0] === program.required_program_track_id,
          ),
          amountCents:
            subscriptions.data!.find(
              (s) => s.student_profile_id === e.student_profile_id,
            )?.amount_cents ?? null,
          change: change
            ? {
                id: change.id,
                status: change.status,
                effectiveAt: change.effective_at,
                attendanceAppliedAt:
                  (change.change_details as { attendanceAppliedAt?: string })
                    ?.attendanceAppliedAt ?? null,
                acceptBefore:
                  (change.change_details as { acceptBefore?: string })
                    ?.acceptBefore ?? change.effective_at,
                accepted:
                  Boolean(change.decided_at) &&
                  ["processing", "scheduled", "applied"].includes(
                    change.status,
                  ),
              }
            : null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    return Response.json(
      {
        ready: !ready.error && ready.data === 2,
        program: {
          title: program.title,
          isPaid: program.is_paid,
          timeZone: program.schedule_timezone || "UTC",
          trackId: program.required_program_track_id ?? null,
          month: program.track_transition_month ?? null,
          priceCents:
            program.track_transition_price_cents ??
            program.price_monthly_cents ??
            0,
        },
        tracks: tracks.data!.filter((t) => t.is_active),
        students,
        applications: applications.data!.map((r) => {
          const selected = requestLinks
            .data!.filter((l) => l.enrollment_request_id === r.id)
            .map((l) => l.program_track_id);
          if (!selected.length && r.program_track_id)
            selected.push(r.program_track_id);
          return {
            id: r.id,
            name: name(r.student_profile_id),
            status: r.status,
            trackId: selected.length === 1 ? selected[0] : null,
          };
        }),
      },
      { headers },
    );
  } catch (error) {
    return failure(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ programId: string }> },
) {
  try {
    const { db, actor, program } = await context(request, params),
      body = await request.json();
    if (
      body.action !== "configure" ||
      body.confirmed !== true ||
      !uuid(body.trackId) ||
      !validBillingMonth(body.month) ||
      !Number.isSafeInteger(body.priceCents) ||
      body.priceCents < 0 ||
      body.priceCents > 1_000_000
    )
      throw Error(
        "Review the required schedule, month and proposed price first.",
      );
    const saved = await db.rpc(
      "configure_section_transition" as never,
      {
        p_program: program.id,
        p_actor: actor,
        p_track: body.trackId,
        p_month: body.month,
        p_price: body.priceCents,
      } as never,
    );
    if (saved.error) throw Error(saved.error.message);
    return Response.json({ saved: true }, { headers });
  } catch (error) {
    return failure(error);
  }
}
