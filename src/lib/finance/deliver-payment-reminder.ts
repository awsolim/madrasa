import type { PaymentReminder } from "./payment-reminder";

export async function deliverPaymentReminder(entry: PaymentReminder, fingerprint: string, deps: {
  claim: () => Promise<string | null>;
  stillUnpaid: () => Promise<boolean>;
  send: (attemptId: string) => Promise<{ skipped: boolean }>;
  record: (attemptId: string, sent: boolean) => Promise<void>;
}) {
  if (entry.fingerprint !== fingerprint) return "changed" as const;
  if (!entry.eligible) return "skipped" as const;
  let attempt: string | null;
  try { attempt = await deps.claim(); } catch { return "failed" as const; }
  if (!attempt) return "skipped" as const;
  let sent = false;
  let outcome: "sent" | "skipped" | "failed" = "failed";
  try {
    if (!await deps.stillUnpaid()) outcome = "skipped";
    else {
      const result = await deps.send(attempt);
      sent = !result.skipped;
      outcome = sent ? "sent" : "skipped";
    }
  } catch { outcome = "failed"; }
  // Delivery cannot be undone. A logging outage must not invite a resend.
  try { await deps.record(attempt, sent); } catch { return sent ? "sent-unrecorded" as const : "failed" as const; }
  return outcome;
}
