import { workspacePath } from "./navigation-paths";

const stateKey = "madrasaNavigationOrigin";
const pendingKey = "madrasa:pending-navigation-origin";
type Origin = { href: string; viewer: string };

function safePath(value: string, currentPath: string) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return null;
  const slug = currentPath.match(/^\/m\/([^/]+)/)?.[1];
  if (!slug) return null;
  let url: URL;
  try { url = new URL(value, "https://local.invalid"); } catch { return null; }
  if (url.origin !== "https://local.invalid") return null;
  const path = workspacePath(url.pathname, slug);
  if (path !== `/m/${slug}` && !path.startsWith(`/m/${slug}/`)) return null;
  if (/^\/(?:login|signup|forgot-password|auth)(?:\/|$)/.test(path.slice(`/m/${slug}`.length))) return null;
  return `${path}${url.search}${url.hash}`;
}

function originFrom(href: string, currentPath: string, viewer: string): Origin | null {
  const destination = safePath(href, currentPath);
  const source = safePath(`${currentPath}${window.location.search}${window.location.hash}`, currentPath);
  if (!destination || !source || destination.split(/[?#]/)[0] === currentPath) return null;
  return { href: source, viewer };
}

// Local workspace transitions can attach the origin to their actual history entry.
export function navigationEntryState(href: string, currentPath: string, viewer: string) {
  const origin = originFrom(href, currentPath, viewer);
  return origin ? { [stateKey]: origin } : null;
}

export function navigationReplacementState() {
  const origin = window.history.state?.[stateKey];
  // Pass only our metadata. Copying Next's __NA/_N markers makes its patched
  // History API skip updating usePathname/useSearchParams for the new URL.
  return origin ? { [stateKey]: origin } : null;
}

// Next-managed transitions cannot accept custom state. Hand the origin to the
// destination's workspace provider, then bind it to that new history entry.
export function rememberNavigationOrigin(href: string, currentPath: string, viewer: string) {
  try {
    const origin = originFrom(href, currentPath, viewer);
    const target = safePath(href, currentPath)?.split(/[?#]/)[0];
    if (origin && target) window.sessionStorage.setItem(pendingKey, JSON.stringify({ origin, target, at: Date.now() }));
  } catch { /* Direct navigation remains available without storage. */ }
}

export function attachPendingNavigationOrigin(pathname: string, viewer: string) {
  try {
    const pending = JSON.parse(window.sessionStorage.getItem(pendingKey) || "null");
    if (!pending || pending.target !== pathname) return;
    window.sessionStorage.removeItem(pendingKey);
    const age = Date.now() - pending.at;
    if (pending.origin?.viewer !== viewer || !Number.isFinite(age) || age < 0 || age > 30_000 || !safePath(pending.origin.href, pathname)) return;
    window.history.replaceState({ ...window.history.state, [stateKey]: pending.origin }, "", window.location.href);
  } catch { /* A deep link uses its explicit fallback. */ }
}

export function previousNavigationOrigin(pathname: string, viewer: string): string | null {
  const origin = window.history.state?.[stateKey] as Origin | undefined;
  if (!origin || origin.viewer !== viewer || window.history.length <= 1) return null;
  const href = safePath(origin.href, pathname);
  return href && href.split(/[?#]/)[0] !== pathname ? href : null;
}

export function navigationOriginLabel(href: string, fallback: string) {
  const path = href.split(/[?#]/)[0];
  if (/\/admin\/masjid$/.test(path)) return "Masjid";
  if (/\/(?:programs|classes)$/.test(path)) return "Classes";
  if (/\/finances$/.test(path)) return "Finances";
  if (/\/students$/.test(path)) return "Students";
  if (/\/applications$/.test(path)) return "Applications";
  if (/\/(?:inbox|announcements)$/.test(path)) return "Inbox";
  return fallback;
}
