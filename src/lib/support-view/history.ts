const visitKey = "madrasaSupportVisit";
const closedKey = "madrasa:closed-support-visits";
type Visit = { id: string; scope: string; returnHref: string };

function closedVisits(): string[] {
  try {
    const value: unknown = JSON.parse(window.sessionStorage.getItem(closedKey) || "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch { return []; }
}

// iframe pages share the browser's joint history. A closed visit may remain
// behind the Members entry, but revisiting it must not reopen the account.
export function supportViewVisit(scope: string, returnHref: string): Visit & { closed: boolean } {
  const previous = window.history.state?.[visitKey] as Visit | undefined;
  const visit = previous?.scope === scope && typeof previous.id === "string"
    ? previous : { id: crypto.randomUUID(), scope, returnHref };
  if (visit !== previous) window.history.replaceState({ ...window.history.state, [visitKey]: visit }, "", window.location.href);
  return { ...visit, closed: closedVisits().includes(visit.id) };
}

export function closeSupportViewVisit(id: string) {
  try { window.sessionStorage.setItem(closedKey, JSON.stringify([...new Set([...closedVisits(), id])].slice(-100))); } catch { /* Explicit exit still works when storage is disabled. */ }
}
