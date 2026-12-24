"use client";

import { useEffect, useState } from "react";
import { AccountConnectionError, accountConnectionMessage } from "@/components/auth/account-connection-error";
import { useRouter } from "next/navigation";
import { QuietPageLoadingState } from "@/components/data/data-loading";
import { loadCachedSession } from "@/lib/client-cache";
import { useSessionIdentity } from "@/hooks/use-session-identity";
import { browserHref } from "@/lib/navigation-paths";

export function PortalRouteGuard({ children, slug }: { children: React.ReactNode; slug: string }) {
  const router = useRouter();
  const sessionIdentity = useSessionIdentity();
  const [allowedUserId, setAllowedUserId] = useState<string | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const startupTimeout = setTimeout(() => { if (!cancelled) setAccessError(accountConnectionMessage); }, 10_000);

    void (async () => {
      const session = await loadCachedSession();
      if (cancelled) {
        return;
      }

      setAccessError(null);
      if (session?.user.id) {
        setAllowedUserId(session.user.id);
        return;
      }

      setAllowedUserId(null);
      // Action links from email must survive sign-in. Ordinary signed-out
      // history entries still return to the guest starting point.
      const path = window.location.pathname || "";
      const local = path.startsWith(`/m/${slug}/`) ? path.slice(`/m/${slug}`.length) : path;
      const actionLink = /^\/portal\/schedule-changes\/[0-9a-f-]{36}$/i.test(local);
      const destination = actionLink ? `/m/${slug}/login?returnTo=${encodeURIComponent(`/m/${slug}${local}`)}` : `/m/${slug}/programs`;
      router.replace(browserHref(destination, slug, window.location.hostname));
    })().catch(() => { if (!cancelled) setAccessError(accountConnectionMessage); }).finally(() => clearTimeout(startupTimeout));

    return () => {
      cancelled = true;
      clearTimeout(startupTimeout);
    };
  }, [router, slug, sessionIdentity, attempt]);

  if (accessError) return <AccountConnectionError slug={slug} onRetry={() => { setAccessError(null); setAttempt(value => value + 1); }} />;

  if (sessionIdentity && allowedUserId === sessionIdentity) {
    return <>{children}</>;
  }

  return <QuietPageLoadingState />;
}
