import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { isCurrentEnrollmentStatus } from "@/lib/programs/enrollment-status";
import type { SupportSnapshot, SupportMessage } from "./types";
import type { authorizeSupportView } from "./access";

type DB = SupabaseClient<Database>;
type Context = Awaited<ReturnType<typeof authorizeSupportView>>;
const programFields = "id,title,summary,description,thumbnail_url,location,schedule,schedule_notes,schedule_timezone,is_paid,is_ongoing,price_monthly_cents,price_annual_cents,accepting_applications,publication_status,lifecycle_status,is_active,age_range_text,audience_gender" as const;
const requestFields = "id,program_id,student_profile_id,status,requested_at,reviewed_at,review_note,decision_note,payment_type,approved_price_monthly_cents,approved_price_annual_cents,payment_bypassed,payment_bypass_external,admission_completed_at" as const;

function checked<T>(result: { data: T[] | null; error: unknown }, label: string, limit = 500): T[] {
  if (result.error || !result.data || result.data.length > limit) throw new Error(`Could not load ${label}. Refresh or choose a smaller account.`);
  return result.data;
}

export async function loadSupportSnapshot(db: DB, { mosque, profile }: Context): Promise<SupportSnapshot> {
  const links = profile.account_type === "parent" ? checked(await db.from("parent_child_links").select("child_profile_id").eq("mosque_id", mosque.id).eq("parent_profile_id", profile.id).limit(51), "family links", 50) : [];
  const childIds = links.map(link => link.child_profile_id);
  const ids = [profile.id, ...childIds];
  const ownership = profile.account_type === "parent"
    ? `student_profile_id.eq.${profile.id},parent_profile_id.eq.${profile.id}` : `student_profile_id.eq.${profile.id}`;
  const programs = checked(await db.from("programs").select(programFields).eq("mosque_id", mosque.id).order("created_at", { ascending: false }).limit(501), "classes");
  const programIds = programs.map(program => program.id);
  const [childrenResult, enrollmentsResult, requestsResult, subscriptionsResult, stateResult] = await Promise.all([
    links.length ? db.from("profiles").select("id,full_name,email,phone_number,account_type,date_of_birth,gender").in("id", childIds).limit(51) : { data: [], error: null },
    ids.length && programIds.length ? db.from("enrollments").select("id,program_id,student_profile_id,program_track_id,status,created_at").in("program_id", programIds).in("student_profile_id", ids).limit(501) : { data: [], error: null },
    db.from("enrollment_requests").select(`${requestFields},student_dismissed_at`).eq("mosque_id", mosque.id).or(ownership).order("requested_at", { ascending: false }).limit(501),
    db.from("program_subscriptions").select("program_id,student_profile_id,status").eq("mosque_id", mosque.id).or(ownership).limit(501),
    db.from("teacher_notification_state").select("notification_key,seen_at,dismissed_at").eq("user_id", profile.id).limit(1001),
  ]);
  const children = checked(childrenResult, "children", 50);
  const enrollments = checked(enrollmentsResult, "enrollments");
  // A historical parent ID is insufficient: the current family link is required.
  const requests = checked(requestsResult, "applications").filter(row => ids.includes(row.student_profile_id) && programIds.includes(row.program_id) && (!row.student_dismissed_at || row.status === "approved" && !row.admission_completed_at));
  const subscriptions = checked(subscriptionsResult, "subscriptions").filter(row => row.student_profile_id && ids.includes(row.student_profile_id) && row.program_id && programIds.includes(row.program_id));
  const notificationState = checked(stateResult, "notification state", 1000);
  const seen = new Set(notificationState.filter(row => row.seen_at).map(row => row.notification_key));
  const dismissed = new Set(notificationState.filter(row => row.dismissed_at).map(row => row.notification_key));
  const active = enrollments.filter(row => isCurrentEnrollmentStatus(row.status));
  const activeIds = [...new Set(active.map(row => row.program_id))];
  const enrollmentIds = active.map(row => row.id);
  const [tracksResult, enrollmentTracksResult, announcementsResult, notesResult, withdrawalsResult] = await Promise.all([
    programIds.length ? db.from("program_tracks").select("id,program_id,name,schedule,location,is_active").in("program_id", programIds).eq("is_active", true).limit(501) : { data: [], error: null },
    enrollmentIds.length ? db.from("enrollment_tracks").select("enrollment_id,program_track_id").in("enrollment_id", enrollmentIds).limit(501) : { data: [], error: null },
    activeIds.length ? db.from("program_announcements").select("id,program_id,message,created_at,target_program_track_ids,deleted_at").in("program_id", activeIds).order("created_at", { ascending: false }).limit(101) : { data: [], error: null },
    activeIds.length && ids.length ? db.from("program_student_notes").select("id,program_id,student_profile_id,message,created_at,seen_at").eq("mosque_id", mosque.id).in("program_id", activeIds).in("student_profile_id", ids).eq("recipient_profile_id", profile.id).order("created_at", { ascending: false }).limit(101) : { data: [], error: null },
    db.from("withdrawal_requests").select("id,program_id,student_profile_id,status,requested_at,reviewed_at").eq("mosque_id", mosque.id).or(profile.account_type === "parent" ? `${ownership},requested_by.eq.${profile.id}` : ownership).is("student_dismissed_at", null).order("requested_at", { ascending: false }).limit(101),
  ]);
  const tracks = checked(tracksResult, "class sections");
  const enrollmentTracks = checked(enrollmentTracksResult, "selected sections");
  const announcements = checked(announcementsResult, "announcements", 101);
  const notes = checked(notesResult, "messages", 101);
  const withdrawals = checked(withdrawalsResult, "withdrawals", 101).filter(row => ids.includes(row.student_profile_id) && programIds.includes(row.program_id));
  const receiptsResult = announcements.length ? await db.from("program_announcement_receipts").select("announcement_id,read_at,dismissed_at").eq("profile_id", profile.id).in("announcement_id", announcements.map(row => row.id)).limit(102) : { data: [], error: null };
  const receipts = checked(receiptsResult, "message receipts", 101);
  const messages: SupportMessage[] = [];
  for (const row of announcements.slice(0, 100)) {
    const enrolled = active.filter(enrollment => enrollment.program_id === row.program_id);
    const joinedAt = enrolled.map(enrollment => enrollment.created_at).sort()[0];
    const selectedTracks = new Set(enrolled.flatMap(enrollment => [...enrollmentTracks.filter(link => link.enrollment_id === enrollment.id).map(link => link.program_track_id), ...(enrollment.program_track_id ? [enrollment.program_track_id] : [])]));
    const targets = row.target_program_track_ids ?? [];
    const receipt = receipts.find(receipt => receipt.announcement_id === row.id);
    if (receipt?.dismissed_at || joinedAt && Date.parse(row.created_at) < Date.parse(joinedAt) || targets.length && selectedTracks.size && !targets.some(id => selectedTracks.has(id))) continue;
    messages.push({ id: row.id, kind: "announcement", title: "Class announcement", programId: row.program_id, message: row.deleted_at ? "This announcement was deleted." : row.message, createdAt: row.created_at, unread: !receipt?.read_at });
  }
  for (const row of notes.slice(0, 100)) {
    if (!active.some(enrollment => enrollment.program_id === row.program_id && enrollment.student_profile_id === row.student_profile_id)) continue;
    messages.push({ id: row.id, kind: "note", title: "Message from your class", programId: row.program_id, studentId: row.student_profile_id, message: row.message, createdAt: row.created_at, unread: !row.seen_at });
  }
  for (const row of requests) {
    const key = [row.id, row.status, row.reviewed_at ?? row.requested_at ?? ""].join(":");
    if (dismissed.has(key) || row.status === "pending" && !row.reviewed_at) continue;
    messages.push({ id: `request:${row.id}`, requestId: row.id, kind: "application", title: row.status === "approved" && !row.admission_completed_at ? "Complete registration" : "Application update", programId: row.program_id, studentId: row.student_profile_id, message: row.decision_note || row.review_note || `Application ${row.status}.`, createdAt: row.reviewed_at || row.requested_at, unread: !seen.has(key) });
  }
  for (const row of withdrawals.slice(0, 100)) {
    const key = ["withdrawal", row.id, row.status, row.reviewed_at ?? row.requested_at ?? ""].join(":");
    if (dismissed.has(key)) continue;
    messages.push({ id: `withdrawal:${row.id}`, kind: "withdrawal", title: "Withdrawal update", programId: row.program_id, studentId: row.student_profile_id, message: `Withdrawal ${row.status}.`, createdAt: row.reviewed_at || row.requested_at, unread: !seen.has(key) });
  }
  const ownedProgramIds = new Set([...enrollments.map(row => row.program_id), ...requests.map(row => row.program_id), ...messages.map(row => row.programId)]);
  return { mosque, profile, children, enrollments, requests, subscriptions, tracks: tracks.filter(row => ownedProgramIds.has(row.program_id)), enrollmentTracks,
    programs: programs.filter(row => ownedProgramIds.has(row.id) || row.is_active && row.publication_status === "published" && row.lifecycle_status !== "archived"),
    messages: messages.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 100),
    inboxLimited: announcements.length > 100 || notes.length > 100 || withdrawals.length > 100 || messages.length > 100,
  };
}
