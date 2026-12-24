import { createSupabaseServiceClient } from "@/lib/supabase/service";
import { escapeHtml, renderEmailShell, sendEmail } from "@/lib/email/resend";
import { logServerError } from "@/lib/monitoring/log-error";
import { madrasaSupport, safeSupportPage } from "@/lib/help/contact";

export const runtime = "nodejs";

type ReportProblemBody = {
  message?: string;
  url?: string;
  category?: "problem" | "question";
  reference?: string;
};

export async function POST(request: Request) {
  try {
    const authorization = request.headers.get("authorization") ?? "";
    const token = authorization.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : "";
    if (!token) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const body = (await request.json().catch(() => ({}))) as ReportProblemBody;
    const message = typeof body.message === "string" ? body.message.trim() : "";
    const category = body.category ?? "problem";
    const reference =
      typeof body.reference === "string" &&
      /^[a-z0-9:_-]{1,80}$/i.test(body.reference)
        ? body.reference
        : null;
    const page = safeSupportPage(body.url);
    if (
      !message ||
      message.length > 5000 ||
      !["problem", "question"].includes(category)
    ) {
      return Response.json(
        { error: "Please describe what happened." },
        { status: 400 },
      );
    }

    const supabase = createSupabaseServiceClient();
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser(token);
    if (userError || !user) {
      return Response.json({ error: "Not authenticated." }, { status: 401 });
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("full_name, account_type")
      .eq("id", user.id)
      .maybeSingle();
    const reporterName = profile?.full_name?.trim() || user.email || "A user";
    const recipient = process.env.REPORT_PROBLEM_EMAIL || madrasaSupport.email;
    const title = category === "question" ? "Help request" : "Problem report";

    if (recipient) {
      await sendEmail({
        to: recipient,
        subject: `${title} · ${reporterName}`,
        html: renderEmailShell({
          eyebrow: "Madrasa",
          title,
          body: `
            <p style="margin:0 0 12px;"><strong>From:</strong> ${escapeHtml(reporterName)} (${escapeHtml(user.email ?? "no email")})</p>
            <p style="margin:0 0 12px;"><strong>Account type:</strong> ${escapeHtml(profile?.account_type ?? "unknown")}</p>
            <p style="margin:0 0 12px;"><strong>Page:</strong> ${escapeHtml(page ?? "unknown")}</p>
            ${reference ? `<p style="margin:0 0 12px;"><strong>Reference:</strong> ${escapeHtml(reference)}</p>` : ""}
            <p style="margin:0;white-space:pre-wrap;">${escapeHtml(message)}</p>
          `,
        }),
        text: `From: ${reporterName} (${user.email ?? "no email"})\nAccount type: ${profile?.account_type ?? "unknown"}\nPage: ${page ?? "unknown"}${reference ? `\nReference: ${reference}` : ""}\n\n${message}`,
        replyTo: user.email ?? undefined,
      });
    } else {
      // No recipient configured — still keep a durable record so this isn't silently lost.
      await logServerError(supabase, {
        source: "report-problem.no-recipient-configured",
        message,
        context: { userId: user.id, url: body.url ?? null },
      });
    }

    return Response.json({ ok: true });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Report could not be sent.";
    await logServerError(createSupabaseServiceClient(), {
      source: "account.report-problem",
      message,
    });
    return Response.json({ error: message }, { status: 500 });
  }
}
