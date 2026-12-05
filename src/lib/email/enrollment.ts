import "server-only";

import { createSupabaseServiceClient } from "@/lib/supabase/service";
import type { Database } from "@/lib/supabase/types";
import { escapeHtml, getTenantAppUrl, notificationPreferenceInstructionsHtml, notificationPreferenceInstructionsText, renderEmailShell, sendEmail } from "@/lib/email/resend";
import { getProgramApplicationReviewerProfileIds } from "@/lib/push/program-recipients";
import { sendPushNotification } from "@/lib/push/send-push";
import { sendProfileNotificationEmails } from "@/lib/email/notifications";
import { filterNotificationRecipients } from "@/lib/notifications/preferences";

type EnrollmentRequest = Database["public"]["Tables"]["enrollment_requests"]["Row"];
type Program = Database["public"]["Tables"]["programs"]["Row"];
type Mosque = Database["public"]["Tables"]["mosques"]["Row"];
type Profile = Database["public"]["Tables"]["profiles"]["Row"];

type EnrollmentEmailContext = {
  request: EnrollmentRequest;
  program: Program;
  mosque: Mosque;
  student: Profile | null;
  parent: Profile | null;
  teacher: Profile | null;
};

function compactIds(ids: Array<string | null | undefined>) {
  return Array.from(new Set(ids.filter((id): id is string => Boolean(id))));
}

function profileName(profile: Pick<Profile, "full_name" | "email"> | null | undefined, fallback: string) {
  return profile?.full_name?.trim() || profile?.email?.trim() || fallback;
}

function portalInboxUrl(mosqueSlug: string) {
  return getTenantAppUrl(mosqueSlug, "/portal/announcements");
}

function registrationConfirmationUrl(mosqueSlug: string, requestId: string) {
  return getTenantAppUrl(mosqueSlug, `/registration/${requestId}`);
}

function teacherInboxUrl(mosqueSlug: string) {
  return getTenantAppUrl(mosqueSlug, "/teacher/inbox");
}

function renderShell(title: string, body: string, action?: { label: string; href: string }, preview?: string) {
  return renderEmailShell({ title, body, footer: notificationPreferenceInstructionsHtml, action, preview });
}

async function loadEnrollmentEmailContexts(requestIds: string[]) {
  const supabase = createSupabaseServiceClient();
  const { data: requests, error: requestsError } = await supabase.from("enrollment_requests").select("*").in("id", requestIds);

  if (requestsError) {
    throw new Error(requestsError.message);
  }

  const requestRows = requests ?? [];
  if (requestRows.length === 0) {
    return [];
  }

  const programIds = compactIds(requestRows.map((request) => request.program_id));
  const mosqueIds = compactIds(requestRows.map((request) => request.mosque_id));
  const studentIds = compactIds(requestRows.map((request) => request.student_profile_id));
  const parentIds = compactIds(requestRows.map((request) => request.parent_profile_id));

  const [{ data: programs }, { data: mosques }, { data: students }, { data: parents }] = await Promise.all([
    supabase.from("programs").select("*").in("id", programIds),
    supabase.from("mosques").select("*").in("id", mosqueIds),
    studentIds.length ? supabase.from("profiles").select("*").in("id", studentIds) : Promise.resolve({ data: [] as Profile[] }),
    parentIds.length ? supabase.from("profiles").select("*").in("id", parentIds) : Promise.resolve({ data: [] as Profile[] }),
  ]);

  const teacherIds = compactIds((programs ?? []).map((program) => program.director_profile_id ?? program.teacher_profile_id));
  const { data: teachers } = teacherIds.length
    ? await supabase.from("profiles").select("*").in("id", teacherIds)
    : { data: [] as Profile[] };

  return requestRows
    .map((request): EnrollmentEmailContext | null => {
      const program = (programs ?? []).find((item) => item.id === request.program_id) ?? null;
      const mosque = (mosques ?? []).find((item) => item.id === request.mosque_id) ?? null;
      if (!program || !mosque) {
        return null;
      }

      return {
        request,
        program,
        mosque,
        student: (students ?? []).find((item) => item.id === request.student_profile_id) ?? null,
        parent: request.parent_profile_id ? (parents ?? []).find((item) => item.id === request.parent_profile_id) ?? null : null,
        teacher: (program.director_profile_id ?? program.teacher_profile_id)
          ? (teachers ?? []).find((item) => item.id === (program.director_profile_id ?? program.teacher_profile_id)) ?? null
          : null,
      };
    })
    .filter((context): context is EnrollmentEmailContext => Boolean(context));
}

export async function sendEnrollmentSubmittedEmails(requestIds: string[], userId: string) {
  const contexts = await loadEnrollmentEmailContexts(requestIds);
  const ownedContexts = contexts.filter(({ request }) => request.student_profile_id === userId || request.parent_profile_id === userId);

  const supabase = createSupabaseServiceClient();
  const results = await Promise.all(
    ownedContexts.map(async ({ request, program, mosque, student, parent }) => {
      const studentName = profileName(student, "A student");
      const parentName = parent ? profileName(parent, "A parent") : null;
      const requesterText = `${studentName} · ${program.title}${parentName ? `\nSubmitted by ${parentName}.` : ""}`;

      const managerIds = await getProgramApplicationReviewerProfileIds(supabase, program);
      await sendPushNotification(supabase, {
        recipientProfileIds: managerIds,
        title: `New application · ${program.title}`,
        body: requesterText,
        url: teacherInboxUrl(mosque.slug),
        category: "applications",
      });

      const managerDelivery = await sendProfileNotificationEmails(supabase, managerIds, {
        includeAdmins: true,
        adminAction: { label: "Review Request", href: getTenantAppUrl(mosque.slug, `/admin/programs/${program.id}/applications`) },
        eventKey: `application-submitted:${request.id}:staff`,
        category: "applications",
        subject: `New application · ${program.title}`,
        title: "New application",
        message: requesterText,
        preview: `${studentName}.${parentName ? ` Submitted by ${parentName}.` : " Ready for review."}`,
        action: { label: "Review application", href: getTenantAppUrl(mosque.slug, `/teacher/classes/${program.id}/applications?requestId=${request.id}`) },
        replyTo: parent?.email ?? student?.email ?? null,
      });

      const recipient = parent ?? student;
      const recipientAllowsEmail = recipient
        ? (await filterNotificationRecipients(supabase, [recipient.id], "applications", "email")).length > 0
        : false;
      const confirmation = recipient?.email && recipientAllowsEmail ? await sendEmail({
        to: recipient.email,
        subject: `Application received · ${program.title}`,
        html: renderShell("Application received", `<p style="margin:0 0 12px;"><strong>${escapeHtml(studentName)}</strong><br>${escapeHtml(program.title)}</p><p style="margin:0;">Awaiting the director’s review.</p>`, { label: "View application", href: getTenantAppUrl(mosque.slug, `/portal/classes?tab=applications&requestId=${request.id}`) }, `${studentName}. Awaiting the director’s review.`),
        text: `${studentName} · ${program.title}\nAwaiting the director’s review.\n\nView application: ${getTenantAppUrl(mosque.slug, `/portal/classes?tab=applications&requestId=${request.id}`)}\n\n${notificationPreferenceInstructionsText}`,
        idempotencyKey: `application-submitted:${request.id}:applicant`,
      }) : { ok: true as const, skipped: true as const, reason: "Applicant profile has no email." };

      return {
        sent: managerDelivery.sent + (confirmation.skipped ? 0 : 1),
        skipped: managerDelivery.skipped + (confirmation.skipped ? 1 : 0),
      };
    }),
  );

  return results.reduce((total, result) => ({ sent: total.sent + result.sent, skipped: total.skipped + result.skipped }), { sent: 0, skipped: 0 });
}

export async function sendEnrollmentReviewedEmail(requestId: string, reviewerUserId: string) {
  const [context] = await loadEnrollmentEmailContexts([requestId]);
  if (!context) {
    throw new Error("Enrollment request not found.");
  }

  const supabase = createSupabaseServiceClient();
  const { data: canManage, error: canManageError } = await supabase.rpc("can_decide_program_applications", {
    check_program_id: context.program.id,
    check_profile_id: reviewerUserId,
  });

  if (canManageError || !canManage) {
    throw new Error("You cannot send email for this enrollment request.");
  }

  const recipient = context.parent ?? context.student;
  if (!recipient?.email) {
    return { sent: 0, skipped: 1 };
  }
  const [recipientId] = await filterNotificationRecipients(supabase, [recipient.id], "applications", "email");
  if (!recipientId) {
    return { sent: 0, skipped: 1 };
  }

  const studentName = profileName(context.student, "the student");
  const className = context.program.title;
  const status = context.request.status;
  const isApproved = status === "approved";
  const isRejected = status === "rejected";
  const isCancelled = status === "cancelled";
  const title = isApproved ? "Application approved" : isRejected ? "Application not accepted" : isCancelled ? "Application cancelled" : status === "waitlisted" ? "Added to waitlist" : "Application updated";
  const needsConfirmation = isApproved && !context.request.admission_completed_at;
  const action = needsConfirmation
    ? "Complete registration to join, even if nothing is due today. Sign in with the account used to apply."
    : isApproved ? "Registration is complete." : "View the application for details.";
  const actionHref = needsConfirmation ? registrationConfirmationUrl(context.mosque.slug, context.request.id) : portalInboxUrl(context.mosque.slug);
  const body = `
    <p style="margin:0 0 12px;"><strong>${escapeHtml(studentName)}</strong><br>${escapeHtml(className)}</p>
    <p style="margin:0;">${escapeHtml(action)}</p>
  `;

  const result = await sendEmail({
    to: recipient.email,
    subject: `${title} · ${className}`,
    html: renderShell(title, body, { label: needsConfirmation ? "Complete Registration" : "View application", href: needsConfirmation ? actionHref : getTenantAppUrl(context.mosque.slug, `/portal/classes?tab=applications&requestId=${context.request.id}`) }, `${studentName}. ${action}`),
    text: `${studentName} · ${className}\n${action}\n${needsConfirmation ? actionHref : getTenantAppUrl(context.mosque.slug, `/portal/classes?tab=applications&requestId=${context.request.id}`)}\n\n${notificationPreferenceInstructionsText}`,
    idempotencyKey: `application-reviewed:${context.request.id}:${status}`,
  });

  return { sent: result.skipped ? 0 : 1, skipped: result.skipped ? 1 : 0 };
}
