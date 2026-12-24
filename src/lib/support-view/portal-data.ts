import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import type { authorizeSupportView } from "./access";
import type { PortalBundle, PortalRow } from "./portal-types";
import { isCurrentEnrollmentStatus } from "@/lib/programs/enrollment-status";
import { loadSupportTeacher } from "./teacher-data";
import { madrasaSupport } from "@/lib/help/contact";
import { immediateTransitionQuote } from "@/lib/programs/section-transition";

type DB = SupabaseClient<Database>;
type Context = Awaited<ReturnType<typeof authorizeSupportView>>;
const familyFields = "id,full_name,email,phone_number,avatar_url,age,gender,date_of_birth,account_type";
const personFields = "id,full_name,avatar_url,teacher_credentials,teacher_whatsapp_number";
async function rows(query: PromiseLike<{ data: unknown; error: unknown }>, label: string): Promise<PortalRow[]> {
  const result = await query;
  if (result.error || !Array.isArray(result.data) || result.data.length > 1000) throw new Error(`Could not load ${label}.`);
  return result.data as PortalRow[];
}
const ids = (data: PortalRow[], field = "id") => [...new Set(data.flatMap(row => typeof row[field] === "string" ? [row[field] as string] : []))];

// Only explicit, scoped SELECTs. No client-selected SQL, tables, RPCs, filters,
// JWT signing, SET ROLE, or credentials are accepted by this endpoint.
export async function loadSupportPortal(db: DB, context: Context): Promise<PortalBundle> {
  if(context.profile.account_type === "teacher") return loadSupportTeacher(db,context);
  const {mosque,profile}=context;
  const tables: PortalBundle["tables"] = {};
  tables.mosques = await rows(db.from("mosques").select("*").eq("id", mosque.id).limit(1), "masjid");
  tables.parent_child_links = profile.account_type === "parent"
    ? await rows(db.from("parent_child_links").select("*").eq("mosque_id", mosque.id).eq("parent_profile_id", profile.id).limit(1001), "family links") : [];
  const familyIds = [...new Set([profile.id, ...ids(tables.parent_child_links, "child_profile_id")])];
  tables.profiles = await rows(db.from("profiles").select(familyFields).in("id", familyIds).limit(1001), "family");
  tables.mosque_memberships = await rows(db.from("mosque_memberships").select("mosque_id,profile_id,role,status,teacher_approval_status").eq("mosque_id", mosque.id).eq("profile_id", profile.id).limit(1001), "membership");
  // The catalog is visible to this family; private/draft programs are included
  // only when an existing family application or enrollment gives context.
  const catalog = await rows(db.from("programs").select("*").eq("mosque_id", mosque.id).limit(1001), "classes");
  const catalogIds = ids(catalog);
  tables.enrollments = catalogIds.length ? await rows(db.from("enrollments").select("*").in("program_id", catalogIds).in("student_profile_id", familyIds).limit(1001), "enrollments") : [];
  const ownership = profile.account_type === "parent"
    ? `student_profile_id.eq.${profile.id},parent_profile_id.eq.${profile.id}` : `student_profile_id.eq.${profile.id}`;
  tables.enrollment_requests = await rows(db.from("enrollment_requests").select("*").eq("mosque_id", mosque.id).or(ownership).in("student_profile_id", familyIds).order("requested_at", { ascending: false }).limit(1001), "applications");
  tables.withdrawal_requests = await rows(db.from("withdrawal_requests").select("*").eq("mosque_id", mosque.id).or(profile.account_type === "parent" ? `${ownership},requested_by.eq.${profile.id}` : ownership).in("student_profile_id", familyIds).limit(1001), "withdrawals");
  tables.program_payment_terms = await rows(db.from("program_payment_terms").select("id,enrollment_request_id,opening_tuition,amount_cents,billing_months,monthly_billing_timezone,payment_type,status").eq("mosque_id",mosque.id).or(ownership).in("student_profile_id",familyIds).limit(1001),"payment terms");
  const owned = new Set([...ids(tables.enrollments, "program_id"), ...ids(tables.enrollment_requests, "program_id")]);
  tables.programs = catalog.filter(row => owned.has(String(row.id)) || row.is_active === true && row.publication_status === "published" && row.lifecycle_status !== "archived");
  const programIds = ids(tables.programs);
  const scheduleChanges = programIds.length ? await rows(db.from("program_track_switch_requests").select("id,program_id,student_profile_id,status,effective_at,change_details").in("program_id",programIds).in("student_profile_id",familyIds).eq("recipient_profile_id",profile.id).not("change_details","is",null).limit(1001),"schedule changes") : [];
  tables.reviewed_schedule_changes = scheduleChanges.map(c => {
    const d=c.change_details as Record<string,unknown>;
    let billingStartsAt=c.effective_at;
    if(d.attendanceOnAcceptance && c.status==='awaiting_acceptance') {try{billingStartsAt=immediateTransitionQuote(String(d.transitionDeadlineMonth),String(d.timeZone),d.priceChanged?String(d.renewalAt):null).billingStartsAt;}catch{/* Expired requests stay readable. */}}
    return {id:c.id,programId:c.program_id,studentId:c.student_profile_id,status:c.status,effectiveAt:c.effective_at,billingStartsAt,attendanceOnAcceptance:d.attendanceOnAcceptance??false,attendanceAppliedAt:d.attendanceAppliedAt??null,programTitle:d.programTitle,studentName:d.studentName,fromNames:d.fromNames,toNames:d.toNames,oldAmountCents:d.oldAmountCents,amountCents:d.amountCents,paymentType:d.paymentType,priceChanged:d.priceChanged,timeZone:d.timeZone,transitionMonth:d.transitionMonth??null,transitionDeadlineMonth:d.transitionDeadlineMonth??null,acceptBefore:d.acceptBefore??c.effective_at,contact:d.transitionMonth?madrasaSupport:null,error:c.status==="review"?"The teacher needs to review this change.":null};
  });
  const related = async (name: "program_tracks" | "program_sessions" | "program_details", fields = "*") => programIds.length
    ? rows(db.from(name).select(fields).in("program_id", programIds).limit(1001), name) : [];
  const [tracks, sessions, details, subscriptions, payments, notificationState] = await Promise.all([
    related("program_tracks"), related("program_sessions"), related("program_details"),
    rows(db.from("program_subscriptions").select("id,mosque_id,program_id,student_profile_id,parent_profile_id,program_track_id,enrollment_request_id,status,payment_type,amount_cents,currency,current_period_start,current_period_end,cancel_at_period_end").eq("mosque_id", mosque.id).or(ownership).in("student_profile_id", familyIds).limit(1001), "subscriptions"),
    programIds.length ? rows(db.from("program_payments").select("id,program_id,student_profile_id,amount_cents,currency,paid_at,tax_receipt_status").in("program_id", programIds).in("student_profile_id", familyIds).order("paid_at", { ascending: false }).limit(1001), "payments") : [],
    rows(db.from("teacher_notification_state").select("notification_key,seen_at,dismissed_at,user_id").eq("user_id", profile.id).limit(1001), "notification state"),
  ]);
  Object.assign(tables, { program_tracks: tracks, program_sessions: sessions, program_details: details, program_subscriptions: subscriptions, program_payments: payments, teacher_notification_state: notificationState });
  tables.notification_delivery_preferences = await rows(db.from("notification_delivery_preferences").select("profile_id,category,push_enabled,email_enabled").eq("profile_id",profile.id).limit(1001), "notification preferences");
  tables.push_subscriptions = await rows(db.from("push_subscriptions").select("id,profile_id").eq("profile_id",profile.id).limit(1), "notification availability");
  const active = tables.enrollments.filter(row => isCurrentEnrollmentStatus(String(row.status)));
  const activeProgramIds = ids(active, "program_id");
  const [enrollmentTracks, requestTracks, trackSessions, announcements, notes] = await Promise.all([
    tables.enrollments.length ? rows(db.from("enrollment_tracks").select("*").in("enrollment_id", ids(tables.enrollments)).limit(1001), "enrollment sections") : [],
    tables.enrollment_requests.length ? rows(db.from("enrollment_request_tracks").select("*").in("enrollment_request_id", ids(tables.enrollment_requests)).limit(1001), "application sections") : [],
    tracks.length ? rows(db.from("program_track_sessions").select("*").in("program_track_id", ids(tracks)).limit(1001), "section sessions") : [],
    activeProgramIds.length ? rows(db.from("program_announcements").select("*").in("program_id", activeProgramIds).order("created_at", { ascending: false }).limit(1001), "announcements") : [],
    activeProgramIds.length ? rows(db.from("program_student_notes").select("*").eq("mosque_id", mosque.id).eq("recipient_profile_id", profile.id).in("student_profile_id", familyIds).in("program_id", activeProgramIds).order("created_at", { ascending: false }).limit(1001), "messages") : [],
  ]);
  Object.assign(tables, { enrollment_tracks: enrollmentTracks, enrollment_request_tracks: requestTracks, program_track_sessions: trackSessions,
    program_announcements: announcements, program_student_notes: notes.filter(n => active.some(e => e.program_id === n.program_id && e.student_profile_id === n.student_profile_id)) });
  tables.program_announcement_receipts = announcements.length ? await rows(db.from("program_announcement_receipts").select("*").eq("profile_id", profile.id).in("announcement_id", ids(announcements)).limit(1001), "receipts") : [];
  const peopleIds = [...new Set([...ids(catalog, "director_profile_id"), ...ids(catalog, "teacher_profile_id"), ...ids(announcements, "author_profile_id"), ...ids(notes, "author_profile_id"), ...ids(tables.enrollment_requests, "reviewed_by")])].filter(id => !familyIds.includes(id));
  if (peopleIds.length) tables.profiles.push(...await rows(db.from("profiles").select(personFields).in("id", peopleIds).limit(1001), "class staff"));
  // Existing read-only public detail RPC supplies exactly the same hero/content
  // as the real portal. Viewer-dependent fields are filled by the read adapter.
  const publicDetails: PortalBundle["publicDetails"] = {};
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(3, programIds.length) }, async () => {
    while (cursor < programIds.length) {
      const id = programIds[cursor++];
      const result = await db.rpc("get_program_detail_snapshot", { p_slug: mosque.slug, p_program_id: id, p_section: "portal" });
      if (result.error || !result.data) throw new Error("Could not load class details.");
      publicDetails[id] = result.data as unknown as PortalRow;
    }
  }));
  const selectedProfile = tables.profiles.find(row => row.id === profile.id);
  if (!selectedProfile) throw new Error("Account details unavailable.");
  return { profile: selectedProfile, tables, publicDetails };
}
