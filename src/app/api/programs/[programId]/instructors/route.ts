import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { parseAssignmentPermissions } from "@/lib/programs/instructor-assignment";
import { sendProfileNotificationEmails } from "@/lib/email/notifications";
import { getTenantAppUrl } from "@/lib/email/resend";
import { sendPushNotification } from "@/lib/push/send-push";
import { logServerError } from "@/lib/monitoring/log-error";

export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ programId: string }> }) {
  const { programId } = await params;
  const db = createSupabaseServiceClient();
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token) return Response.json({ error: "Not authenticated." }, { status: 401 });
  const { data: { user }, error: authError } = await db.auth.getUser(token);
  if (authError || !user) return Response.json({ error: "Not authenticated." }, { status: 401 });
  let body;
  let permissions;
  try {
    body = await request.json();
    if (body?.confirmed !== true || typeof body.teacherId !== "string" || !/^[0-9a-f-]{36}$/i.test(body.teacherId)) throw new Error("Confirm the teacher assignment.");
    permissions = parseAssignmentPermissions(body.permissions);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Invalid assignment." }, { status: 400 });
  }
  const { data, error } = await db.rpc("admin_assign_class_instructor", {
    p_program_id: programId, p_teacher_id: body.teacherId, p_actor_id: user.id, p_permissions: permissions,
  });
  if (error) return Response.json({ error: error.message }, { status: error.code === "42501" ? 403 : error.code === "23505" ? 409 : error.code === "22023" ? 400 : error.code === "P0002" ? 404 : 500 });
  const result = data as { assignmentId: string; eventId: string; title: string; mosqueId: string };
  // Access has already been saved; a delivery failure must never masquerade as a failed assignment.
  let warning: string | null = null;
  try {
    const { data: mosque, error: mosqueError } = await db.from("mosques").select("slug").eq("id", result.mosqueId).single();
    if (mosqueError || !mosque) throw new Error("Could not find the class link.");
    const path = `/teacher/classes/${programId}`;
    const message = `You now have instructor access to ${result.title}.`;
    const deliveries = await Promise.allSettled([
      sendProfileNotificationEmails(db, [body.teacherId], {
        eventKey: `instructor-assigned:${result.eventId}`, category: "class_updates",
        subject: `Instructor access · ${result.title}`, title: "Instructor access granted", message,
        action: { label: "Open class", href: getTenantAppUrl(mosque.slug, path) },
      }),
      sendPushNotification(db, { recipientProfileIds: [body.teacherId], title: "Instructor access granted", body: result.title, url: `/m/${mosque.slug}${path}`, category: "class_updates" }),
    ]);
    const email = deliveries[0];
    if (email.status === "rejected" || email.value.failed > 0) throw new Error("The assignment email could not be delivered.");
  } catch (error) {
    warning = "Access granted. The notification could not be sent; ask them to open Classes.";
    await logServerError(db, { source: "programs.instructors.assign.notify", message: error instanceof Error ? error.message : warning, context: { programId, assignmentId: result.assignmentId } }).catch(() => null);
  }
  return Response.json({ ok: true, assignmentId: result.assignmentId, warning });
}
