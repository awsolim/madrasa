"use client";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { madrasaSupport, safeSupportPage } from "@/lib/help/contact";
import { loadCachedSession } from "@/lib/client-cache";
import {
  useHideMobileChromeWhileMounted,
  useModalFocusTrap,
} from "@/hooks/use-modal-behavior";
import { supportPortalRuntime } from "@/lib/support-view/portal-runtime";

export function HelpContactDialog({
  onClose,
  initialCategory = "question",
  reference,
}: {
  onClose: () => void;
  initialCategory?: "problem" | "question";
  reference?: string;
}) {
  const [category, setCategory] = useState(initialCategory),
    [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false),
    [sent, setSent] = useState(false),
    [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => {
    if (!busy) onClose();
  };
  useModalFocusTrap(ref, true, close);
  useHideMobileChromeWhileMounted();
  async function send() {
    if (busy || !message.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (supportPortalRuntime())
        throw Error("Sending is disabled in View as user.");
      const session = await loadCachedSession();
      if (!session)
        throw Error(
          "Please sign in to send a message, or use the email or phone below.",
        );
      const response = await fetch("/api/account/report-problem", {
        method: "POST",
        headers: {
          authorization: `Bearer ${session.access_token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          message: message.trim(),
          category,
          reference,
          url: safeSupportPage(window.location.href),
        }),
        signal: AbortSignal.timeout(20000),
      });
      const data = await response.json();
      if (!response.ok || !data.ok)
        throw Error(data.error || "Could not send your message.");
      setSent(true);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Could not send your message. Use the email or phone below.",
      );
    } finally {
      setBusy(false);
    }
  }
  const button =
    "press-feedback min-h-11 rounded-md px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F] disabled:opacity-40";
  return createPortal(
    <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-black/35 p-4">
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-contact-title"
        className="max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-xl bg-white p-5 text-[#26323A] outline-none"
      >
        <h2 id="help-contact-title" className="text-lg font-semibold">
          Help & contact
        </h2>
        {sent ? (
          <p role="status" className="text-sm font-medium text-[#17624F]">
            Message sent. We can reply using your account email.
          </p>
        ) : (
          <>
            <label className="block text-sm">
              What do you need?
              <select
                disabled={busy}
                value={category}
                onChange={(e) =>
                  setCategory(e.target.value as "question" | "problem")
                }
                className="mt-1 h-11 w-full rounded-md border border-[#BAC9C1] bg-white px-3"
              >
                <option value="question">Ask a question</option>
                <option value="problem">Report a problem</option>
              </select>
            </label>
            <label className="block text-sm">
              {category === "problem" ? "What went wrong?" : "How can we help?"}
              <textarea
                disabled={busy}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={4}
                maxLength={5000}
                className="mt-1 w-full rounded-md border border-[#BAC9C1] px-3 py-2"
              />
            </label>
            <p className="text-xs leading-5 text-[#657178]">
              Your account and page are included. Please don’t include passwords
              or card details.
            </p>
            {reference ? (
              <p className="text-xs text-[#657178]">Reference: {reference}</p>
            ) : null}
          </>
        )}
        {error ? (
          <p role="alert" className="text-sm text-[#A63F29]">
            {error}
          </p>
        ) : null}
        <div className="border-t border-[#DDE5E0] pt-3 text-sm">
          <p className="font-medium">Contact Amr</p>
          <p className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
            <a
              href={`mailto:${madrasaSupport.email}`}
              className="text-[#17624F] underline underline-offset-2"
            >
              {madrasaSupport.email}
            </a>
            <a
              href={`tel:${madrasaSupport.phone}`}
              className="text-[#17624F] underline underline-offset-2"
            >
              {madrasaSupport.phoneLabel}
            </a>
          </p>
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={close}
            className={button}
          >
            {sent ? "Done" : "Close"}
          </button>
          {!sent ? (
            <button
              type="button"
              disabled={busy || !message.trim()}
              onClick={() => void send()}
              className={`${button} bg-[#17624F] text-white`}
            >
              {busy ? "Sending…" : "Send message"}
            </button>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
