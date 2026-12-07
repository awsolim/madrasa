"use client";

import { useEffect, useRef, useState } from "react";
import { reportClientError } from "@/lib/monitoring/report-client-error";
import { supportPortalRuntime } from "@/lib/support-view/portal-runtime";
import { loadCachedSession } from "@/lib/client-cache";

export type AccountCheckStage = "session" | "profile";
export const ACCOUNT_CHECK_DEADLINE_MS = 15_000;

/** Covers the whole gate, including SDK work before the HTTP timeout begins. */
export function useAccountCheckRecovery(pending: boolean, stage: AccountCheckStage, profileError: string | null) {
  const latestStage = useRef(stage);
  const [previousPending, setPreviousPending] = useState(pending);
  const [failureStage, setFailureStage] = useState<AccountCheckStage | null>(null);
  // A completed check or a later check starts with a clean recovery state.
  if (previousPending !== pending) {
    setPreviousPending(pending);
    setFailureStage(null);
  }
  useEffect(() => { latestStage.current = stage; }, [stage]);
  useEffect(() => {
    if (!pending || failureStage) return;
    let active = true;
    const timer = window.setTimeout(() => {
      if (!active) return;
      const stalledStage = latestStage.current;
      setFailureStage(stalledStage);
      if (!supportPortalRuntime()) reportClientError(`Account check timed out during ${stalledStage} loading.`, { kind: `account-check:${stalledStage}` });
    }, ACCOUNT_CHECK_DEADLINE_MS);
    return () => { active = false; window.clearTimeout(timer); };
    // A session resolving into a profile lookup must not restart the deadline.
  }, [pending, failureStage]);
  useEffect(() => {
    if (!pending || stage !== "session" || failureStage) return;
    let active = true;
    // Subscribing to session identity alone does not initiate an explicit read.
    // This is shared with outer route guards, so it doesn't duplicate SDK work.
    void loadCachedSession().catch(() => {
      if (!active) return;
      setFailureStage("session");
      if (!supportPortalRuntime()) reportClientError("Account check failed during session loading.", { kind: "account-check:session" });
    });
    return () => { active = false; };
  }, [pending, stage, failureStage]);
  useEffect(() => {
    if (profileError && !supportPortalRuntime()) reportClientError("Account check failed during profile loading.", { kind: "account-check:profile" });
  }, [profileError]);
  return pending ? failureStage : null;
}

/** A new document discards stuck SDK/cache promises while retaining saved login. */
export function retryAccountCheck() {
  window.location.reload();
}
