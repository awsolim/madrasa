"use client";

import Link from "@/components/layout/workspace-link";
import { useWorkspacePathname } from "@/components/layout/workspace-navigation";
import { useSessionIdentity } from "@/hooks/use-session-identity";
import { useCachedQuery } from "@/lib/query-cache";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { completeProfileHref, enrollmentProfileFields, needsFamilyProfileCompletion } from "@/lib/profile-completion";

export function FamilyProfileCompletion({ slug, required = false, children }: { slug: string; required?: boolean; children?: React.ReactNode }) {
  const userId = useSessionIdentity();
  const pathname = useWorkspacePathname();
  const hidden = /\/(auth|login|signup|forgot-password)(\/|$)/.test(pathname) || (!required && pathname.endsWith("/apply"));
  const { data: profile, loading, error, refetch } = useCachedQuery(userId && !hidden ? `profile-completion:${userId}` : null, async () => {
    const result = await createSupabaseBrowserClient().from("profiles").select(enrollmentProfileFields).eq("id", userId!).maybeSingle();
    if (result.error) throw result.error;
    return result.data;
  }, { persist: false, staleTimeMs: 300_000 });

  if (hidden || userId === null) return <>{children}</>;
  if (userId === undefined || loading || profile === undefined || error) {
    if (!required) return null;
    return <div className="py-6 text-sm text-[#52616A]" role="status">{error ? <><p>Your profile could not be checked.</p><button type="button" onClick={() => void refetch()} className="press-feedback mt-2 min-h-11 font-semibold text-[#17624F] underline">Try again</button></> : "Checking your profile…"}</div>;
  }
  if (!needsFamilyProfileCompletion(profile)) return <>{children}</>;
  return <div className={required ? "py-5" : "app-container pt-3"}>
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-l-4 border-[#B99E62] bg-[#FAF7EF] px-4 py-3 text-sm text-[#26323A]">
      <div><p className="font-semibold">Finish your profile</p><p className="mt-1 text-[#52616A]">Add your account and contact details before applying or completing registration.</p></div>
      <Link href={completeProfileHref(slug, pathname)} className="press-feedback inline-flex min-h-11 items-center rounded-lg bg-[#17624F] px-4 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F]">Continue</Link>
    </div>
  </div>;
}
