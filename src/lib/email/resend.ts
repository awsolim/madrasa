import "server-only";

type SendEmailInput = {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  replyTo?: string | null;
  idempotencyKey?: string;
  timeoutMs?: number;
};

type SendEmailResult =
  | { ok: true; skipped: false }
  | { ok: true; skipped: true; reason: string };

export function getAppBaseUrl() {
  return (process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000").replace(/\/$/, "");
}

/**
 * Builds a deep link on the tenant's own installed-PWA origin in production.
 * Local and preview environments keep the path-based /m/{slug} routing because
 * arbitrary subdomains are not normally available there.
 */
export function getTenantAppUrl(slug: string, path = "/") {
  const base = new URL(getAppBaseUrl());
  const rootDomain = (process.env.NEXT_PUBLIC_ROOT_DOMAIN || "madrasa.ca").toLowerCase();
  const hostname = base.hostname.toLowerCase();
  const relativePath = path.replace(/^\/+/, "");
  const isRootDeployment = hostname === rootDomain || hostname === `www.${rootDomain}` || hostname.endsWith(`.${rootDomain}`);

  if (isRootDeployment) {
    base.hostname = `${slug}.${rootDomain}`;
    base.pathname = "/";
  } else {
    base.pathname = `/m/${slug}/`;
  }
  base.search = "";
  base.hash = "";
  return new URL(relativePath, base).toString();
}

export function escapeHtml(value: string | null | undefined) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export type EmailContentBlock =
  | { type: "paragraph"; text: string }
  | { type: "facts"; items: Array<{ label: string; value: string }> }
  | { type: "choices"; items: Array<{ title: string; text: string }> }
  | { type: "contact"; email: string; phone: string; phoneLabel: string };

/** Email copy has its own readable layout; phone notifications stay separate. */
export function renderEmailContent(blocks: EmailContentBlock[]) {
  return blocks.map(block => {
    if (block.type === "paragraph") return `<p style="margin:0 0 18px;">${escapeHtml(block.text)}</p>`;
    if (block.type === "facts") return `<table role="presentation" style="width:100%;border-collapse:collapse;margin:6px 0 24px;border-top:1px solid #e3e7e3;border-bottom:1px solid #e3e7e3;">${block.items.map(item => `<tr><td style="padding:10px 16px 10px 0;vertical-align:top;color:#657178;font-size:14px;">${escapeHtml(item.label)}</td><td style="padding:10px 0;vertical-align:top;color:#26323a;font-size:15px;font-weight:600;">${escapeHtml(item.value)}</td></tr>`).join("")}</table>`;
    if (block.type === "choices") return `<div style="margin:0 0 22px;">${block.items.map((item, index) => `<p style="margin:0 0 18px;"><strong style="color:#26323a;">${index + 1}. ${escapeHtml(item.title)}</strong><br>${escapeHtml(item.text)}</p>`).join("")}</div>`;
    return `<p style="margin:22px 0 0;color:#657178;font-size:14px;">Questions? <a href="mailto:${escapeHtml(block.email)}" style="color:#17624f;text-decoration:underline;">${escapeHtml(block.email)}</a> or <a href="tel:${escapeHtml(block.phone)}" style="color:#17624f;text-decoration:underline;">${escapeHtml(block.phoneLabel)}</a>.</p>`;
  }).join("");
}

export const notificationPreferenceInstructionsText =
  "Email preferences: Profile > Notifications.";

export const notificationPreferenceInstructionsHtml =
  '<p style="margin:24px 0 0;color:#7b858c;font-size:12px;line-height:1.6;">Email preferences: Profile &gt; Notifications.</p>';

export function renderEmailShell(input: {
  eyebrow?: string;
  title: string;
  body: string;
  preview?: string;
  footer?: string;
  action?: { label: string; href: string };
}) {
  const actionHtml = input.action
    ? `<p style="margin:28px 0 0;"><a href="${escapeHtml(input.action.href)}" style="display:inline-block;background:#17624f;color:#ffffff;text-decoration:none;border-radius:8px;padding:13px 20px;font-weight:700;">${escapeHtml(input.action.label)}</a></p><p style="margin:14px 0 0;font-size:12px;line-height:1.6;color:#52616a;">If the button does not work, <a href="${escapeHtml(input.action.href)}" style="color:#17624f;text-decoration:underline;">open this link</a>.</p>`
    : "";
  const preview = input.preview ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(input.preview)}</div>` : "";
  const context = input.eyebrow ? `<p style="margin:0 0 10px;color:#52616a;font-size:14px;">${escapeHtml(input.eyebrow)}</p>` : "";
  return `<!doctype html><html><body style="margin:0;background:#f4f1e8;padding:28px 16px;font-family:Arial,Helvetica,sans-serif;color:#26323a;">${preview}<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e3ded3;border-radius:20px;padding:30px;">${context}<h1 style="margin:0 0 18px;font-size:24px;line-height:1.25;color:#26323a;">${escapeHtml(input.title)}</h1><div style="font-size:15px;line-height:1.7;color:#52616a;">${input.body}</div>${actionHtml}${input.footer ?? ""}<p style="margin:30px 0 0;border-top:1px solid #ece8df;padding-top:18px;color:#7b858c;font-size:12px;">Madrasa</p></div></body></html>`;
}

export async function sendEmail({ to, subject, html, text, replyTo, idempotencyKey, timeoutMs }: SendEmailInput): Promise<SendEmailResult> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  const isTestEnvironment = process.env.MADRASA_TEST_ENVIRONMENT === "true";
  const testRecipient = process.env.EMAIL_TEST_RECIPIENT?.trim();

  if (isTestEnvironment && !testRecipient) {
    return { ok: true, skipped: true, reason: "Test email delivery is disabled until EMAIL_TEST_RECIPIENT is configured." };
  }

  if (!apiKey) {
    return { ok: true, skipped: true, reason: "Missing RESEND_API_KEY." };
  }

  if (!from) {
    return { ok: true, skipped: true, reason: "Missing RESEND_FROM_EMAIL." };
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey.slice(0, 256) } : {}),
    },
    body: JSON.stringify({
      from,
      to: isTestEnvironment ? testRecipient : to,
      subject: isTestEnvironment ? `[TEST] ${subject}` : subject,
      html,
      text,
      reply_to: replyTo || undefined,
    }),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Resend email failed with ${response.status}${detail ? `: ${detail}` : ""}`);
  }

  return { ok: true, skipped: false };
}
