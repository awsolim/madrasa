import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import type { authorizeSupportView } from "./access";
import type { PortalBundle, PortalRow } from "./portal-types";

type DB = SupabaseClient<Database>;
async function rows(
  query: PromiseLike<{ data: unknown; error: unknown }>,
  label: string,
): Promise<PortalRow[]> {
  const result = await query;
  if (result.error || !Array.isArray(result.data) || result.data.length > 1000)
    throw Error(`Could not load ${label}.`);
  return result.data as PortalRow[];
}
const ids = (data: PortalRow[], key = "id") => [
  ...new Set(
    data.flatMap((r) => (typeof r[key] === "string" ? [r[key] as string] : [])),
  ),
];

export async function loadSupportTeacher(
  db: DB,
  { mosque, profile }: Awaited<ReturnType<typeof authorizeSupportView>>,
): Promise<PortalBundle> {
  const t: PortalBundle["tables"] = {};
  const catalog = await rows(
    db.from("programs").select("*").eq("mosque_id", mosque.id).limit(1001),
    "classes",
  );
  const ownAssignments = catalog.length
    ? await rows(
        db
          .from("program_teachers")
          .select("*")
          .in("program_id", ids(catalog))
          .eq("teacher_profile_id", profile.id)
          .limit(1001),
        "assignments",
      )
    : [];
  t.programs = catalog.filter(
    (p) =>
      p.director_profile_id === profile.id ||
      p.teacher_profile_id === profile.id ||
      ownAssignments.some((a) => a.program_id === p.id),
  );
  const programIds = ids(t.programs);
  const director = (p: PortalRow) =>
    p.director_profile_id === profile.id ||
    p.teacher_profile_id === profile.id ||
    ownAssignments.some((a) => a.program_id === p.id && a.role === "director");
  const capabilities = [
    ["can_view_student_records", "can_view_program_student_records"],
    ["can_manage_enrollments", "can_manage_program_enrollments"],
    ["can_view_applications", "can_view_program_applications"],
    ["can_decide_applications", "can_decide_program_applications"],
    ["can_manage_finances", "can_manage_program_finances"],
    ["can_edit_class", "can_edit_program_details"],
    ["can_announce", "can_announce_program"],
    ["can_send_direct_invitations", "can_send_program_direct_invitations"],
  ] as const;
  t.support_teacher_capabilities = await Promise.all(
    programIds.map(async (programId) => {
      const pairs = await Promise.all(
        capabilities.map(async ([flag, rpc]) => {
          const result = await db.rpc(rpc, {
            check_program_id: programId,
            check_profile_id: String(profile.id),
          });
          if (result.error)
            throw Error("Teacher permissions could not be verified.");
          return [flag, result.data === true] as const;
        }),
      );
      return { program_id: programId, ...Object.fromEntries(pairs) };
    }),
  );
  const permitted = (flag: string) =>
    t.support_teacher_capabilities
      .filter((c) => c[flag] === true)
      .map((c) => String(c.program_id));
  const apps = permitted("can_view_applications"),
    finance = permitted("can_manage_finances"),
    records = permitted("can_view_student_records");
  const scoped = async (
    name: keyof Database["public"]["Tables"],
    programs = programIds,
  ) =>
    programs.length
      ? rows(
          db.from(name).select("*").in("program_id", programs).limit(1001),
          name,
        )
      : [];
  const entries = await Promise.all([
    scoped("program_teachers"),
    scoped("program_tracks"),
    scoped("program_sessions"),
    scoped("enrollments"),
    scoped("enrollment_requests", [...new Set([...apps, ...finance])]),
    scoped("program_subscriptions", finance),
    scoped("program_payment_terms", finance),
    scoped("program_payments", finance),
    scoped("program_finance_audit_events", finance),
    scoped("withdrawal_requests", permitted("can_manage_enrollments")),
    scoped("program_announcements"),
    scoped("program_student_notes", records),
    scoped(
      "program_instructor_events",
      t.programs.filter(director).map((p) => String(p.id)),
    ),
    scoped("program_track_switch_requests", [
      ...new Set([...apps, ...permitted("can_manage_enrollments")]),
    ]),
    scoped("program_details"),
  ]);
  [
    t.program_teachers,
    t.program_tracks,
    t.program_sessions,
    t.enrollments,
    t.enrollment_requests,
    t.program_subscriptions,
    t.program_payment_terms,
    t.program_payments,
    t.program_finance_audit_events,
    t.withdrawal_requests,
    t.program_announcements,
    t.program_student_notes,
    t.program_instructor_events,
    t.program_track_switch_requests,
    t.program_details,
  ] = entries;
  t.support_instructor_counts = t.programs.map((p) => ({
    program_id: p.id,
    count: t.program_teachers.filter(
      (a) =>
        a.program_id === p.id &&
        a.role === "instructor" &&
        a.teacher_profile_id,
    ).length,
  }));
  t.program_teachers = t.program_teachers.filter(
    (a) =>
      a.teacher_profile_id === profile.id ||
      t.programs.some((p) => p.id === a.program_id && director(p)),
  );
  // Private contacts are loaded only for classes where this teacher can see them.
  const studentIds = ids(
    t.enrollments.filter(
      (e) =>
        records.includes(String(e.program_id)) ||
        finance.includes(String(e.program_id)),
    ),
    "student_profile_id",
  );
  const requestStudents = ids(t.enrollment_requests, "student_profile_id");
  const privateIds = [...new Set([...studentIds, ...requestStudents])];
  t.parent_child_links = privateIds.length
    ? await rows(
        db
          .from("parent_child_links")
          .select("*")
          .eq("mosque_id", mosque.id)
          .in("child_profile_id", privateIds)
          .limit(1001),
        "parents",
      )
    : [];
  const contacts = [
    ...new Set([
      profile.id,
      ...privateIds,
      ...ids(t.parent_child_links, "parent_profile_id"),
      ...ids(t.enrollment_requests, "parent_profile_id"),
    ]),
  ];
  t.profiles = await rows(
    db
      .from("profiles")
      .select(
        "id,full_name,email,phone_number,avatar_url,age,gender,date_of_birth,account_type,teacher_credentials,teacher_whatsapp_number",
      )
      .in("id", contacts)
      .limit(1001),
    "profiles",
  );
  const people = [
    ...new Set([
      ...ids(t.enrollments, "student_profile_id"),
      ...ids(t.program_teachers, "teacher_profile_id"),
      ...ids(t.program_announcements, "author_profile_id"),
      ...ids(t.enrollment_requests, "reviewed_by"),
      ...ids(t.programs, "director_profile_id"),
      ...ids(t.programs, "teacher_profile_id"),
    ]),
  ].filter((id) => !contacts.includes(id));
  if (people.length)
    t.profiles.push(
      ...(await rows(
        db
          .from("profiles")
          .select("id,full_name,avatar_url,account_type,teacher_credentials")
          .in("id", people)
          .limit(1001),
        "names",
      )),
    );
  t.mosques = await rows(
    db.from("mosques").select("*").eq("id", mosque.id).limit(1),
    "masjid",
  );
  t.mosque_memberships = await rows(
    db
      .from("mosque_memberships")
      .select("*")
      .eq("mosque_id", mosque.id)
      .eq("profile_id", profile.id)
      .limit(1001),
    "membership",
  );
  t.teacher_notification_state = await rows(
    db
      .from("teacher_notification_state")
      .select("*")
      .eq("user_id", profile.id)
      .limit(1001),
    "notification state",
  );
  t.enrollment_tracks = t.enrollments.length
    ? await rows(
        db
          .from("enrollment_tracks")
          .select("*")
          .in("enrollment_id", ids(t.enrollments))
          .limit(1001),
        "sections",
      )
    : [];
  t.enrollment_request_tracks = t.enrollment_requests.length
    ? await rows(
        db
          .from("enrollment_request_tracks")
          .select("*")
          .in("enrollment_request_id", ids(t.enrollment_requests))
          .limit(1001),
        "application sections",
      )
    : [];
  t.program_track_sessions = t.program_tracks.length
    ? await rows(
        db
          .from("program_track_sessions")
          .select("*")
          .in("program_track_id", ids(t.program_tracks))
          .limit(1001),
        "sessions",
      )
    : [];
  t.program_announcement_receipts = t.program_announcements.length
    ? await rows(
        db
          .from("program_announcement_receipts")
          .select("*")
          .in("announcement_id", ids(t.program_announcements))
          .eq("profile_id", profile.id)
          .limit(1001),
        "receipts",
      )
    : [];
  t.notification_delivery_preferences = await rows(
    db
      .from("notification_delivery_preferences")
      .select("*")
      .eq("profile_id", profile.id)
      .limit(1001),
    "preferences",
  );
  t.push_subscriptions = [];
  return {
    profile: t.profiles.find((p) => p.id === profile.id)!,
    tables: t,
    publicDetails: {},
  };
}
