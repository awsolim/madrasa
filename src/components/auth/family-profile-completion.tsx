"use client";

import { useState } from "react";
import Link from "@/components/layout/workspace-link";
import { useWorkspacePathname } from "@/components/layout/workspace-navigation";
import { useSessionIdentity } from "@/hooks/use-session-identity";
import { retryAccountCheck, useAccountCheckRecovery } from "@/hooks/use-account-check-recovery";
import { useCachedQuery } from "@/lib/query-cache";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { completeProfileHref, enrollmentProfileFields, needsFamilyProfileCompletion } from "@/lib/profile-completion";
import { performClientLogout } from "@/lib/client-cache";

export function FamilyProfileCompletion({ slug, required = false, children }: { slug: string; required?: boolean; children?: React.ReactNode }) {
  const userId = useSessionIdentity();
  const pathname = useWorkspacePathname();
  const [signingOut, setSigningOut] = useState(false);
  const [logoutError, setLogoutError] = useState(false);
  const hidden = /\/(auth|login|signup|forgot-password)(\/|$)/.test(pathname) || (!required && pathname.endsWith("/apply"));
  const { data: profile, loading, error } = useCachedQuery(userId && !hidden ? `profile-completion:${userId}` : null, async () => {
    const result = await createSupabaseBrowserClient().from("profiles").select(enrollmentProfileFields).eq("id", userId!).maybeSingle();
    if (result.error) throw result.error;
    return result.data;
  }, { persist: false, staleTimeMs: 300_000 });
  const pending = !hidden && userId !== null && !error && (userId === undefined || loading || profile === undefined);
  const timedOutStage = useAccountCheckRecovery(pending, userId === undefined ? "session" : "profile", hidden ? null : error);

  async function signOut() {
    setSigningOut(true);
    setLogoutError(false);
    try { await performClientLogout(slug); }
    catch { setLogoutError(true); setSigningOut(false); }
  }

  const signOutButton = <><button type="button" onClick={() => void signOut()} disabled={signingOut} className="press-feedback min-h-11 rounded-lg border border-[#B9C3C8] px-4 font-semibold text-[#26323A] disabled:opacity-50">{signingOut ? "Signing out…" : "Sign out"}</button>{logoutError ? <p role="alert" className="mt-2 text-sm text-[#9D2E23]">Could not sign out. Please try again.</p> : null}</>;

  if (hidden || userId === null) return <>{children}</>;
  if (userId === undefined || loading || profile === undefined || error) {
    if (!required) return null;
    return <main className="flex min-h-dvh items-center justify-center bg-white px-6 py-10"><div className="w-full max-w-md text-sm text-[#52616A]" role={error || timedOutStage ? "alert" : "status"}>{error || timedOutStage ? <><h1 className="text-lg font-semibold text-[#26323A]">We couldn’t open your account</h1><p className="mt-2">Your account details could not be checked. Check your connection and try again.</p><div className="mt-4 flex flex-wrap gap-3"><button type="button" onClick={retryAccountCheck} className="press-feedback min-h-11 rounded-lg bg-[#17624F] px-4 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F]">Try again</button>{userId ? signOutButton : null}</div></> : <div className="flex items-center gap-3"><span aria-hidden="true" className="h-5 w-5 animate-spin rounded-full border-2 border-[#D6DCE0] border-t-[#17624F]" />Checking your account…</div>}</div></main>;
  }
  if (!needsFamilyProfileCompletion(profile)) return <>{children}</>;
  if (required) return <main className="flex min-h-dvh items-center justify-center bg-[#FAF7EF] px-6 py-10">
    <div className="w-full max-w-md text-[#26323A]">
      <h1 className="text-2xl font-semibold">Complete your account setup</h1>
      <p className="mt-3 leading-relaxed text-[#52616A]">Your account is missing required details. Complete setup to continue using Madrasa.</p>
      <p className="mt-3 text-sm text-[#52616A]">Your existing applications and class registrations will stay on this account.</p>
      <div className="mt-6 flex flex-wrap gap-3">
        <Link href={completeProfileHref(slug, pathname)} className="press-feedback inline-flex min-h-11 items-center rounded-lg bg-[#17624F] px-4 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F]">Complete setup</Link>
        {signOutButton}
      </div>
    </div>
  </main>;
  return <div className={required ? "py-5" : "app-container pt-3"}>
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-l-4 border-[#B99E62] bg-[#FAF7EF] px-4 py-3 text-sm text-[#26323A]">
      <div><p className="font-semibold">Finish your profile</p><p className="mt-1 text-[#52616A]">Add your account and contact details before applying or completing registration.</p></div>
      <Link href={completeProfileHref(slug, pathname)} className="press-feedback inline-flex min-h-11 items-center rounded-lg bg-[#17624F] px-4 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F]">Continue</Link>
    </div>
  </div>;
}
