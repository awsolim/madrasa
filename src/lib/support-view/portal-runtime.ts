import type { createSupportPortalClient } from "./portal-client";
type Runtime = { slug: string; client: ReturnType<typeof createSupportPortalClient> };
let runtime: Runtime | null = null;
export function supportPortalRuntime() { return runtime; }
export function installSupportPortal(runtimeValue: Runtime) {
  if (typeof window === "undefined" || window.parent === window) throw new Error("Support portal requires an isolated viewer.");
  runtime = runtimeValue;
}

export function supportPortalHref(base: string, value: string) {
  const target = new URL(value, "https://support.invalid");
  const query = new URLSearchParams(target.search);
  query.set("path", target.pathname);
  return `${base}?${query}`;
}
export function isSupportPortalPath(path: string, slug: string) {
  return path === `/m/${slug}/portal` || path.startsWith(`/m/${slug}/portal/`)
    || path === `/m/${slug}/teacher` || path.startsWith(`/m/${slug}/teacher/`)
    || path.startsWith(`/m/${slug}/programs/`) || path.startsWith(`/m/${slug}/registration/`)
    || path === `/m/${slug}/auth/complete-profile`;
}
