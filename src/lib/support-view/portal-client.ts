import type { PortalBundle, PortalRow } from "./portal-types";
import { isCurrentEnrollmentStatus } from "@/lib/programs/enrollment-status";
import { teacherSnapshot } from "./teacher-client";

export const SUPPORT_READ_ONLY = "Actions are unavailable while viewing another account.";
const denied = () => ({ data: null, error: { message: SUPPORT_READ_ONLY, code: "SUPPORT_READ_ONLY" }, count: null });
const current = (row: PortalRow) => isCurrentEnrollmentStatus(String(row.status));

// A deliberately small SELECT adapter. All rows were already authorized and
// scoped on the server. Unknown operations fail closed; nothing goes to Supabase.
export function createSupportPortalClient(bundle: PortalBundle, slug: string) {
  const table = (name: string) => bundle.tables[name] ?? [];
  const profile = bundle.profile, userId = String(profile.id);
  const children = table("profiles").filter(row => table("parent_child_links").some(link => link.child_profile_id === row.id));
  const programs = table("programs"), tracks = table("program_tracks"), enrollments = table("enrollments");
  const requests = table("enrollment_requests");
  const visibleRequests = requests.filter(row => !row.student_dismissed_at || row.status === "approved" && !row.admission_completed_at);
  const people = table("profiles");
  // This is UI identity data, not a JWT or a usable Supabase/Stripe credential.
  const session = { access_token: "support-view-no-login-token", refresh_token: "", expires_in: 0, token_type: "readonly",
    user: { id: userId, email: profile.email, user_metadata: { full_name: profile.full_name, account_type: profile.account_type }, app_metadata: {}, aud: "readonly", created_at: "" } };
  function detail(id: unknown) {
    const program = programs.find(row => row.id === id || row.public_slug === id);
    if (!program) return { error: "Class unavailable.", program: null, mosque: table("mosques")[0] };
    const programId = program.id;
    const status = (studentId: unknown) => ({ enrolled: enrollments.some(e => e.program_id === programId && e.student_profile_id === studentId && current(e)),
      requestStatus: visibleRequests.find(r => r.program_id === programId && r.student_profile_id === studentId)?.status ?? null });
    return { ...bundle.publicDetails[String(programId)], error: null, mosque: table("mosques")[0], accountType: profile.account_type,
      selfProfile: profile, children, parentChildren: children, ...status(userId), isEnrolled: status(userId).enrolled,
      childStatuses: Object.fromEntries(children.map(child => [String(child.id), status(child.id)])), isStaffForProgram: false };
  }
  function snapshot(name: string, args: Record<string, unknown>) {
    if (args.p_slug && args.p_slug !== slug) return denied();
    if(profile.account_type==="teacher") {
      const data=teacherSnapshot(bundle,name,args);
      return data===undefined?denied():{data:structuredClone(data),error:null};
    }
    const common = { error: null, profile, accountType: profile.account_type, children, enrollments,
      enrollmentTracks: table("enrollment_tracks"), tracks, sessions: table("program_sessions"), links: table("program_track_sessions") };
    let data: unknown;
    if (name === "get_mosque_programs_snapshot") data = { error: null, mosque: table("mosques")[0], programs: programs.filter(p => p.is_active && p.publication_status === "published"), teachers: people, details: table("program_details") };
    else if (name === "get_student_enrollments_snapshot") data = common;
    else if (name === "get_applicant_applications_snapshot") data = { error: null, requests, programs, tracks, subscriptions: table("program_subscriptions"), children, extraStudents: people.filter(p => p.id === userId || children.includes(p)) };
    else if (name === "get_program_detail_snapshot" || name === "get_program_apply_snapshot") data = detail(args.p_program_id);
    else if (name === "get_student_schedule_options_snapshot" || name === "get_student_withdrawal_options_snapshot") {
      const program = programs.find(p => p.id === args.p_program_id);
      data = { ...common, selfProfile: profile, program, tracks: tracks.filter(t => t.program_id === program?.id), enrollments: enrollments.filter(e => e.program_id === program?.id),
        requests: table("withdrawal_requests").filter(r => r.program_id === program?.id && r.status === "pending"), enrolledStudentIds: [...new Set(enrollments.filter(e => e.program_id === program?.id && current(e)).map(e => e.student_profile_id))] };
    } else if (name === "get_registration_confirmation_snapshot") {
      const request = requests.find(r => r.id === args.p_request_id);
      data = request ? { error: null, mosque: table("mosques")[0], request, program: programs.find(p => p.id === request.program_id), track: tracks.find(t => t.id === request.program_track_id), student: people.find(p => p.id === request.student_profile_id), parent: people.find(p => p.id === request.parent_profile_id) ?? null } : { error: "Registration unavailable.", request: null };
    } else if (name === "get_student_inbox_snapshot") data = { ...common, requests: visibleRequests, programs, programTracks: tracks,
      withdrawals: table("withdrawal_requests").filter(w => !w.student_dismissed_at), notes: table("program_student_notes"),
      requestStudents: people, noteStudents: people, requestParents: [profile], requestReviewers: people,
      requestTrackLinks: table("enrollment_request_tracks"), requestSubscriptions: table("program_subscriptions"),
      noteAuthors: people, noteRecipients: people, announcements: table("program_announcements"), announcementAuthors: people, announcementReceipts: table("program_announcement_receipts") };
    else if (name === "get_notification_counts") {
      const state = table("teacher_notification_state"), receipts = table("program_announcement_receipts");
      const key = (r: PortalRow) => [r.id,r.status,r.reviewed_at ?? r.requested_at ?? ""].join(":");
      const requestCount = visibleRequests.filter(r => (r.status !== "pending" || r.reviewed_at) && (r.status === "approved" && !r.admission_completed_at || !state.some(s => s.notification_key === key(r) && s.seen_at))).length
        + table("withdrawal_requests").filter(r => !r.student_dismissed_at && !state.some(s => s.notification_key === `withdrawal:${key(r)}` && s.seen_at)).length;
      data = { announcementCount: table("program_announcements").filter(a => {
        const joined = enrollments.filter(e => e.program_id === a.program_id && current(e));
        if (a.deleted_at || !joined.length || Date.parse(String(a.created_at)) < Math.min(...joined.map(e => Date.parse(String(e.created_at))))) return false;
        const selected = new Set(joined.flatMap(e => [...(e.program_track_id ? [e.program_track_id] : []), ...table("enrollment_tracks").filter(t => t.enrollment_id === e.id).map(t => t.program_track_id)]));
        const targets = Array.isArray(a.target_program_track_ids) ? a.target_program_track_ids : [];
        return (!targets.length || !selected.size || targets.some(t => selected.has(t))) && !receipts.some(r => r.announcement_id === a.id && (r.read_at || r.dismissed_at));
      }).length,
        noteCount: table("program_student_notes").filter(n => !n.seen_at).length, requestCount:requestCount+table("reviewed_schedule_changes").filter(c=>c.status==="awaiting_acceptance").length,
        actionRequired: visibleRequests.some(r => r.status === "approved" && !r.admission_completed_at) || table("reviewed_schedule_changes").some(c=>c.status==="awaiting_acceptance") };
    } else return denied();
    return { data: structuredClone(data), error: null };
  }

  function from(name: string) {
    let data = [...table(name)], error = name in bundle.tables ? null : denied().error;
    let single = false, head = false, count: number | null = null;
    const builder = {
      select: (_fields?: string, options?: { count?: string; head?: boolean }) => { count = options?.count ? data.length : null; head = Boolean(options?.head); return builder; },
      eq: (field: string, value: unknown) => filter(row => row[field] === value),
      neq: (field: string, value: unknown) => filter(row => row[field] !== value),
      is: (field: string, value: unknown) => filter(row => (row[field] ?? null) === value),
      in: (field: string, values: unknown[]) => filter(row => values.includes(row[field])),
      gt: (field: string, value: string) => filter(row => String(row[field]) > value),
      gte: (field: string, value: string) => filter(row => String(row[field]) >= value),
      lt: (field: string, value: string) => filter(row => String(row[field]) < value),
      lte: (field: string, value: string) => filter(row => String(row[field]) <= value),
      not: (field: string, op: string, value: unknown) => op === "is" ? filter(row => (row[field] ?? null) !== value) : block(),
      order: (field: string, options?: { ascending?: boolean }) => { data.sort((a,b) => String(a[field] ?? "").localeCompare(String(b[field] ?? "")) * (options?.ascending === false ? -1 : 1)); return builder; },
      limit: (n: number) => { data = data.slice(0,n); return builder; },
      range: (start: number, end: number) => { data = data.slice(start,end+1); return builder; },
      maybeSingle: () => { single = true; return builder; },
      single: () => { single = true; return builder; },
      abortSignal: () => builder,
      insert: () => block(), update: () => block(), upsert: () => block(), delete: () => block(),
      then: <TResult1 = unknown, TResult2 = never>(resolve?: ((result: { data: unknown; error: unknown; count: number | null }) => TResult1 | PromiseLike<TResult1>) | null, reject?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null) => Promise.resolve({ data: error || head ? null : structuredClone(single ? data[0] ?? null : data), error, count: count === null ? null : data.length }).then(resolve,reject),
    };
    function filter(predicate: (row: PortalRow) => boolean) { data = data.filter(predicate); return builder; }
    function block() { error = denied().error; return builder; }
    return builder;
  }
  const channel = { on: () => channel, subscribe: () => channel, unsubscribe: async () => "ok" };
  return { from, rpc: async (name: string, args: Record<string, unknown> = {}) => snapshot(name,args),
    auth: { getSession: async () => ({ data: { session }, error: null }), getUser: async () => ({ data: { user: session.user }, error: null }),
      onAuthStateChange: (callback: (event: string, value: typeof session) => void) => { let active = true; void Promise.resolve().then(() => { if (active) callback("INITIAL_SESSION",session); }); return { data: { subscription: { unsubscribe() { active = false; } } } }; },
      signOut: async () => denied(), updateUser: async () => denied(), setSession: async () => denied(), signInWithPassword: async () => denied() },
    channel: () => channel, removeChannel: async () => "ok", removeAllChannels: async () => [],
    storage: { from: () => ({ upload: async () => denied(), remove: async () => denied(), createSignedUrl: async () => denied() }) },
  };
}
