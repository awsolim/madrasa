import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import { sendProfileNotificationEmails } from "@/lib/email/notifications";
import { getTenantAppUrl } from "@/lib/email/resend";
import { getProgramLeadershipProfileIds } from "@/lib/push/program-recipients";
import { sendPushNotification } from "@/lib/push/send-push";
import { logServerError } from "@/lib/monitoring/log-error";
import { scheduleResponseNotice, type ScheduleResponseOutcome, type ScheduleResponseSource } from "./schedule-response";

type DB = SupabaseClient<Database>;
type Delivery = { key: string; outcome: ScheduleResponseOutcome; change: ScheduleResponseSource & { program_id: string; student_profile_id: string; staff_response_deliveries?: Record<string, Record<string, boolean>> } };

/** Separate durable queue: family delivery must never suppress a staff response. */
export async function deliverScheduleResponses(db: DB) {
  const queue = await db.rpc("schedule_response_delivery_queue" as never);
  if (queue.error) throw Error("Could not read schedule-response notifications.");
  for (const item of (queue.data ?? []) as unknown as Delivery[]) {
    try {
      const c = item.change;
      const claim = await db.rpc("claim_schedule_response" as never, { p_id: c.id, p_key: item.key } as never);
      if (claim.error) throw claim.error;
      if (!claim.data) continue;
      const program = await db.from("programs").select("id,mosque_id,director_profile_id,teacher_profile_id,title").eq("id", c.program_id).single();
      if (program.error) throw program.error;
      const mosque = await db.from("mosques").select("slug").eq("id", program.data.mosque_id).single();
      if (mosque.error) throw mosque.error;
      const recipients = await getProgramLeadershipProfileIds(db, program.data);
      const notice = scheduleResponseNotice(c, item.outcome);
      const suffix = `/finances?studentId=${encodeURIComponent(c.student_profile_id)}${item.outcome === "review" ? `&scheduleChangeId=${encodeURIComponent(c.id)}` : ""}&from=schedule-response&scheduleResponse=${item.outcome}`;
      const teacherPath = `/teacher/classes/${c.program_id}${suffix}`;
      const adminPath = `/admin/programs/${c.program_id}${suffix}`;
      // Split by verified masjid role, rather than relying on global account_type.
      const { data: admins, error } = await db.from("mosque_memberships").select("profile_id").eq("mosque_id", program.data.mosque_id).eq("role", "admin").eq("status", "active");
      if (error) throw error;
      const adminIds = new Set((admins ?? []).map(a => a.profile_id));
      for (const profileId of recipients) {
        if (c.staff_response_deliveries?.[item.key]?.[profileId]) continue;
        const path = adminIds.has(profileId) ? adminPath : teacherPath;
        const action = { label: notice.actionLabel, href: getTenantAppUrl(mosque.data.slug, path) };
        const delivery = await sendProfileNotificationEmails(db, [profileId], {
          eventKey: item.key, category: "applications", includeAdmins: true,
          subject: `${notice.title} · ${program.data.title}`, title: notice.title,
          preview: `${program.data.title}. ${notice.message}`,
          message: `${program.data.title}\n${notice.message}`,
          content: [{ type: "paragraph", text: program.data.title }, { type: "paragraph", text: notice.message }],
          action, adminAction: action,
        });
        if (delivery.failed || delivery.reasons.length) throw Error("Staff email delivery failed.");
        const receipt = await db.rpc("record_schedule_response_delivery" as never, { p_id: c.id, p_key: item.key, p_profile: profileId } as never);
        if (receipt.error || !receipt.data) throw Error("Could not record staff email delivery.");
      }
      const ack = await db.rpc("mark_schedule_response_notified" as never, { p_id: c.id, p_key: item.key } as never);
      if (ack.error) throw ack.error;
      if (!ack.data) continue;
      // Email is durably acknowledged before best-effort push, avoiding repeated
      // push alerts when email delivery fails or maintenance workers overlap.
      for (const isAdmin of [false, true]) {
        const ids = recipients.filter(id => adminIds.has(id) === isAdmin);
        if (ids.length) await sendPushNotification(db, { recipientProfileIds: ids, title: notice.title, body: program.data.title, url: `/m/${mosque.data.slug}${isAdmin ? adminPath : teacherPath}`, category: "applications", tag: item.key });
      }
    } catch {
      // Leave this outcome queued; another family's response can still progress.
      await logServerError(db, { source: "program.schedule-response.delivery", message: "Staff response notification remains queued for retry.", context: { changeId: item.change.id } });
    }
  }
}
