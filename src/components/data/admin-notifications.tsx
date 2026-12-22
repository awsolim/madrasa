"use client";
import { adminNotificationDestination } from "@/lib/notifications/admin";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { ApplicationReviewOverlay } from "@/components/data/application-review";
import { TransitionLink } from "@/components/layout/transition-link";
import { useWorkspacePathname, useWorkspaceRouter } from "@/components/layout/workspace-navigation";
import { useAdminNotificationCounts, useSessionUserId } from "@/hooks/use-notification-counts";
import { useRefreshOnReturn } from "@/hooks/use-refresh-on-return";
import { useNotificationReadOnLeave } from "@/hooks/use-notification-read-on-leave";
import { markNotificationsSeen } from "@/lib/notifications/inbox";
import { mergeAdminNotifications, type AdminNotification, type AdminNotificationPage } from "@/lib/notifications/admin";
import { invalidateQueryPrefix, useCachedQuery } from "@/lib/query-cache";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { workspacePath } from "@/lib/navigation-paths";

export function AdminNotifications({ slug }: { slug: string }) {
  const userId = useSessionUserId();
  return userId ? <AdminNotificationCenter key={`${slug}:${userId}`} slug={slug} userId={userId} /> : null;
}

function AdminNotificationCenter({ slug, userId }: { slug: string; userId: string }) {
  const counts = useAdminNotificationCounts(slug);
  const searchParams = useSearchParams();
  const nextPathname = workspacePath(usePathname(), slug);
  const pathname = useWorkspacePathname();
  const router = useWorkspaceRouter();
  const queryView = searchParams.get("notifications");
  const [selection, setSelection] = useState<"attention" | "recent" | null>(null);
  const [markingRead, setMarkingRead] = useState(false);
  const [markError, setMarkError] = useState(false);
  const [readVersion, setReadVersion] = useState(0);
  const defaultFilter = counts.attentionUnreadCount > 0 ? "attention" : counts.recentUnreadCount > 0 ? "recent" : counts.attentionCount > 0 ? "attention" : "recent";
  const filter = queryView === "attention" || queryView === "recent" ? queryView : selection ?? defaultFilter;
  // Choose once when counts arrive; opening an item must not switch views.
  if (selection === null && counts.loaded) setSelection(defaultFilter);
  useEffect(() => {
    // Cached primary pages remain mounted. During a Next-managed transition,
    // the router's destination can render before our browser URL subscriber
    // catches up; the old Masjid panel must not replace that new destination.
    if (nextPathname !== pathname || !pathname.endsWith("/admin/masjid") || !counts.loaded || queryView === "attention" || queryView === "recent") return;
    const query = new URLSearchParams(searchParams.toString());
    query.set("notifications", selection ?? defaultFilter);
    router.replace(`${pathname}?${query}`, { scroll: false });
  }, [counts.loaded, queryView, searchParams, selection, defaultFilter, router, pathname, nextPathname]);
  function selectView(value: "attention" | "recent") {
    setSelection(value);
    const query = new URLSearchParams(searchParams.toString());
    query.set("notifications", value);
    router.replace(`${pathname}?${query}`, { scroll: false });
  }
  async function markAllRead() {
    if (markingRead) return;
    setMarkingRead(true); setMarkError(false);
    try {
      const result = await createSupabaseBrowserClient().rpc("mark_admin_notifications_read", { p_slug: slug });
      if (result.error) throw result.error;
      invalidateQueryPrefix(`admin-notifications:${slug}:${userId}:`);
      setReadVersion(value => value + 1);
      window.dispatchEvent(new Event("tareeqah:notifications-changed"));
    } catch { setMarkError(true); }
    finally { setMarkingRead(false); }
  }
  return <section aria-labelledby="admin-notifications-title" className="space-y-3 pt-4">
    <div className="flex items-center justify-between gap-3">
      <h2 id="admin-notifications-title" className="text-xl font-semibold text-[#26323A]">Notifications</h2>
      {counts.unreadCount > 0 ? <button type="button" disabled={markingRead} onClick={() => void markAllRead()} className="press-feedback min-h-11 rounded-md px-2 text-sm font-semibold text-[#17624F] underline underline-offset-4 focus-visible:outline-2 disabled:opacity-50">{markingRead ? "Marking read…" : "Mark all read"}</button> : null}
    </div>
    {markError ? <p role="alert" className="text-sm text-[#845A1E]">Couldn’t mark notifications read. Try again.</p> : null}
    <div className="grid grid-cols-2 border-b border-[#D5DFDA]" aria-label="Notification views">
      {([['attention','Needs attention',counts.attentionUnreadCount],['recent','Recent activity',counts.recentUnreadCount]] as const).map(([value,label,unread]) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => selectView(value)} className={cn("press-feedback flex min-h-11 items-center justify-center gap-2 border-b-2 px-1 text-sm focus-visible:outline-2 focus-visible:outline-[#17624F]", filter === value ? "border-[#17624F] font-semibold text-[#17624F]" : "border-transparent text-[#657178]")}><span>{label}</span>{unread > 0 ? <span aria-label={`${unread} unread`} className="flex h-5 min-w-5 items-center justify-center rounded-md bg-[#17624F] px-1 text-xs font-semibold tabular-nums text-white">{unread}</span> : null}</button>)}
    </div>
    <AdminNotificationList key={`${filter}:${readVersion}`} slug={slug} userId={userId} filter={filter} />
  </section>;
}

async function loadPage(slug: string, filter: "attention" | "recent", cursor?: AdminNotificationPage["nextCursor"]) {
  const result = await createSupabaseBrowserClient().rpc("get_admin_notification_feed", { p_slug: slug, p_filter: filter, p_limit: 30, ...(cursor ? { p_before: cursor.createdAt, p_before_key: cursor.key } : {}) });
  if (result.error) throw result.error;
  return result.data as unknown as AdminNotificationPage;
}

function AdminNotificationList({ slug, userId, filter }: { slug: string; userId: string; filter: "attention" | "recent" }) {
  const pathname = useWorkspacePathname();
  const active = pathname.replace(/\/$/, "").endsWith("/admin/masjid");
  const { data, error, refetch } = useCachedQuery<AdminNotificationPage>(`admin-notifications:${slug}:${userId}:${filter}`, () => loadPage(slug, filter), { staleTimeMs: 20_000, persist: false });
  const [tail, setTail] = useState<{ source: AdminNotificationPage; page: AdminNotificationPage } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const [readError, setReadError] = useState(false);
  const [review, setReview] = useState<{ programId: string; requestId: string } | null>(null);
  const failedKeys = useRef(new Set<string>());
  const listRef = useRef<HTMLDivElement>(null);
  const lastPage = tail && tail.source === data ? tail.page : data;
  const items = useMemo(() => mergeAdminNotifications(data?.items ?? [], tail && tail.source === data ? tail.page.items : []), [data, tail]);
  const persistSeen = useCallback((keys: string[]) => {
    if (!keys.length) return;
    setSeen(current => new Set([...current,...keys]));
    const failed = () => {
      keys.forEach(key => failedKeys.current.add(key));
      setSeen(current => new Set([...current].filter(key => !keys.includes(key))));
      setReadError(true);
    };
    void markNotificationsSeen(userId, keys).then(ok => {
      if (ok) { keys.forEach(key => failedKeys.current.delete(key)); setReadError(failedKeys.current.size > 0); invalidateQueryPrefix(`admin-notifications:${slug}:${userId}:`); return; }
      failed();
    }).catch(failed);
  }, [userId, slug]);
  useNotificationReadOnLeave({active,paused:Boolean(review),root:listRef,content:items,onLeave:persistSeen});
  const refresh = useCallback(async () => {
    await refetch();
    window.dispatchEvent(new Event("tareeqah:notifications-changed"));
  }, [refetch]);
  useRefreshOnReturn(active && !review, refresh);

  async function loadMore() {
    if (!data || !lastPage?.hasMore || !lastPage.nextCursor || loadingMore) return;
    setLoadingMore(true); setMoreError(null);
    try {
      const page = await loadPage(slug, filter, lastPage.nextCursor);
      setTail({ source: data, page: { ...page, items: mergeAdminNotifications(tail && tail.source === data ? tail.page.items : [], page.items) } });
    } catch { setMoreError("Couldn’t load more notifications. Try again."); }
    finally { setLoadingMore(false); }
  }
  return <>
    {error ? <p role="alert" className="text-sm text-[#845A1E]">Couldn’t load notifications. <button type="button" onClick={() => void refresh()} className="min-h-10 px-1 font-medium underline">Retry</button></p> : null}
    {!data && !error ? <p role="status" className="flex items-center gap-2 py-5 text-sm text-[#657178]"><span className="h-4 w-4 animate-spin rounded-full border-2 border-[#D5DFDA] border-t-[#17624F]" />Loading notifications…</p> : null}
    {readError ? <p role="alert" className="text-sm text-[#845A1E]">Couldn’t save read status. <button type="button" onClick={() => { setReadError(false); persistSeen([...failedKeys.current]); }} className="min-h-10 px-1 font-medium underline">Retry</button></p> : null}
    <div ref={listRef} className="divide-y divide-[#DCE4E0]">{items.map(item => <AdminNotificationRow key={item.key} item={item} unread={item.unread && !seen.has(item.key)} slug={slug} onRead={() => { if (item.unread && !seen.has(item.key)) persistSeen([item.key]); }} onApplication={() => setReview({ programId: item.programId, requestId: item.requestId! })} />)}</div>
    {data && !items.length ? <p className="py-6 text-center text-sm text-[#657178]">{filter === "attention" ? "Nothing needs attention right now." : "No recent activity."}</p> : null}
    {moreError ? <p role="alert" className="text-sm text-[#845A1E]">{moreError}</p> : null}
    {lastPage?.hasMore ? <button type="button" disabled={loadingMore} onClick={() => void loadMore()} className="press-feedback min-h-11 w-full rounded-md border border-[#CDD8D2] px-4 text-sm font-semibold text-[#17624F] focus-visible:outline-2 disabled:opacity-50">{loadingMore ? "Loading…" : "Load more"}</button> : null}
    {review ? <ApplicationReviewOverlay programId={review.programId} requestId={review.requestId} slug={slug} mode="admin" onClose={() => setReview(null)} onChanged={refresh} /> : null}
  </>;
}

function AdminNotificationRow({ item, unread, slug, onRead, onApplication }: { item: AdminNotification; unread: boolean; slug: string; onRead: () => void; onApplication: () => void }) {
  const content = <><span className={cn("mt-1.5 h-2 w-2 rounded-full", unread ? "bg-[#17624F]" : "bg-transparent")} aria-label={unread ? "Unread" : undefined} /><span className="min-w-0"><span className={cn("block break-words text-sm text-[#26323A]", unread ? "font-bold" : "font-medium")}>{item.title}</span><span className={cn("mt-1 block text-sm", item.needsAction ? "font-medium text-[#845A1E]" : "text-[#52616A]")}>{item.message}</span><span className="mt-1.5 block break-words text-xs text-[#657178]">{item.classTitle}</span><time dateTime={item.createdAt} className="mt-1 block text-xs text-[#657178]">{new Date(item.createdAt).toLocaleString("en-CA", { timeZone: "America/Edmonton", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}</time></span><span aria-hidden className="self-center text-xl text-[#8B9992]">›</span></>;
  const className = cn("press-feedback grid min-h-20 w-full grid-cols-[8px_minmax(0,1fr)_12px] gap-3 border-l-[3px] px-3 py-4 text-left focus-visible:outline-2 focus-visible:outline-[#17624F]", unread ? "border-[#17624F] bg-[#EDF5F0]" : "border-[#DCE4E0] bg-transparent");
  return item.kind === "application" && item.requestId ? <button type="button" data-notification-key={unread ? item.key : undefined} onClick={() => { onRead(); onApplication(); }} className={className}>{content}</button> : <TransitionLink href={`/m/${slug}${adminNotificationDestination(item)}`} label={item.title} onClick={onRead} data-notification-key={unread ? item.key : undefined} className={className}>{content}</TransitionLink>;
}
