import { sendPushNotification } from "@/lib/push/send-push";
import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { getTenantAppUrl } from "@/lib/email/resend";
import { sendProfileNotificationEmails } from "@/lib/email/notifications";
import { logServerError } from "@/lib/monitoring/log-error";

export const runtime = "nodejs";

type NotifyBody = {
  noteId?: string;
};

function notificationBody(message: string, attachments: unknown) {
  const trimmed = message.trim();
  if (trimmed) {
    return trimmed.length > 140 ? `${trimmed.slice(0, 137)}...` : trimmed;
  }
  return Array.isArray(attachments) && attachments.length > 0 ? "New attachment" : "New note";
}

export async function POST(request: Request, { params }: { params: Promise<{ programId: string }> }) {
  try {
    const { programId } = await params;
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
    if (!token) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const body = (await request.json()) as NotifyBody;
    if (!body.noteId) {
      return Response.json({ error: "Missing note id." }, { status: 400 });
    }

    const supabase = createSupabaseServiceClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser(token);
    if (userError || !user) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const { data: canManage } = await supabase.rpc("can_manage_program", { check_program_id: programId, check_profile_id: user.id });
    if (!canManage) {
      return Response.json({ error: "You cannot send notifications for this class." }, { status: 403 });
    }

    const { data: note } = await supabase
      .from("program_student_notes")
      .select("*")
      .eq("id", body.noteId)
      .eq("program_id", programId)
      .maybeSingle();
    if (!note) {
      return Response.json({ error: "Note not found." }, { status: 404 });
    }

    const { data: program } = await supabase.from("programs").select("title, mosque_id").eq("id", programId).maybeSingle();
    if (!program) {
      return Response.json({ ok: true });
    }
    const { data: mosque } = await supabase.from("mosques").select("slug").eq("id", program.mosque_id).maybeSingle();
    if (!mosque) {
      return Response.json({ ok: true });
    }
    const { data: recipient } = await supabase.from("profiles").select("full_name").eq("id", note.recipient_profile_id).maybeSingle();
    const studentLabel = recipient?.full_name || "Student";

      await sendPushNotification(supabase, {
      recipientProfileIds: [note.recipient_profile_id],
      title: `New note · ${program.title}`,
      body: `${studentLabel}. ${notificationBody(note.message, note.attachments)}`,
      url: `/m/${mosque.slug}/portal/announcements?tab=notes`,
      category: "messages",
    });
    await sendProfileNotificationEmails(supabase, [note.recipient_profile_id], {
      eventKey: `student-note:${note.id}`,
      category: "messages",
      subject: `New note · ${program.title}`,
      title: "New note",
      preview: `${studentLabel}. ${notificationBody(note.message, note.attachments)}`,
      message: `${studentLabel} · ${program.title}\n${notificationBody(note.message, note.attachments)}`,
      action: { label: "View Note", href: getTenantAppUrl(mosque.slug, "/portal/announcements?tab=notes") },
    }).catch(() => null);

    return Response.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not send note notification.";
    await logServerError(createSupabaseServiceClient(), {
      source: "programs.notes.notify",
      message,
      context: { ...(await params) },
    });
    return Response.json({ error: message }, { status: 500 });
  }
}
