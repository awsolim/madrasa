"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSessionUserId } from "@/hooks/use-notification-counts";
import { useHideMobileChromeWhileMounted, useModalFocusTrap } from "@/hooks/use-modal-behavior";
import { loadCachedSession } from "@/lib/client-cache";
import { useWorkspacePathname, useWorkspaceRouter } from "@/components/layout/workspace-navigation";
import { previousNavigationOrigin } from "@/lib/navigation-origin";
import { supportUuid } from "@/lib/support-view/uuid";
import { closeSupportViewVisit, supportViewVisit } from "@/lib/support-view/history";

export function AdminSupportView({ slug, profileId }: { slug: string; profileId: string }) {
  const viewerId = useSessionUserId();
  return viewerId ? <SupportFrame key={`${slug}:${profileId}:${viewerId}`} slug={slug} profileId={profileId} viewerId={viewerId} /> : <p role="status" className="p-5">Checking admin access…</p>;
}

function SupportFrame({ slug, profileId, viewerId }: { slug: string; profileId: string; viewerId: string }) {
  const router = useWorkspaceRouter(), pathname = useWorkspacePathname();
  const frame = useRef<HTMLIFrameElement>(null), container = useRef<HTMLDivElement>(null);
  const [name, setName] = useState("account");
  const [originAtOpen] = useState(() => previousNavigationOrigin(pathname,viewerId));
  const visit = useRef<ReturnType<typeof supportViewVisit> | null>(null);
  const adminPath = `/m/${slug}/admin`;
  const origin = originAtOpen;
  const returnHref = origin && (origin === adminPath || origin.startsWith(`${adminPath}/`)) && !/\/view(?:[?#]|$)/.test(origin)
    ? origin : `${adminPath}/students`;
  useEffect(() => {
    const current = supportViewVisit(`${viewerId}:${slug}:${profileId}`, returnHref);
    visit.current = current;
    if (current.closed) {
      const saved = current.returnHref;
      router.replace(saved.startsWith(`${adminPath}/`) && !/\/view(?:[?#]|$)/.test(saved) ? saved : `${adminPath}/students`);
    } else if (frame.current) {
      const source = `/support-view/${encodeURIComponent(slug)}/${encodeURIComponent(profileId)}`;
      if (frame.current.getAttribute("src") !== source) frame.current.src = source;
    }
  }, [viewerId, slug, profileId, returnHref, adminPath, router]);
  function exit() {
    // iframe navigation adds browser history entries too. Closing the viewer
    // must leave it directly, rather than go back through the member's pages.
    if (visit.current) closeSupportViewVisit(visit.current.id);
    const lateOrigin = originAtOpen ?? previousNavigationOrigin(pathname, viewerId);
    router.replace(lateOrigin && (lateOrigin === adminPath || lateOrigin.startsWith(`${adminPath}/`)) && !/\/view(?:[?#]|$)/.test(lateOrigin) ? lateOrigin : returnHref);
  }
  useHideMobileChromeWhileMounted();
  useModalFocusTrap(container,true,exit);
  useEffect(() => {
    let active = true;
    async function receive(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow || event.data?.type !== "madrasa:support-read") return;
      const { requestId, programId, portal, financeRead } = event.data;
      if (typeof requestId !== "string" || requestId.length > 80) return;
      const source = event.source as Window;
      if (portal !== true && (portal !== false || typeof programId !== "string" || !supportUuid(programId))) {
        source.postMessage({ type: "madrasa:support-result", requestId, status: 400, body: { error: "Invalid class selection. Close this view and open the class again." } },window.location.origin);
        return;
      }
      try {
        const session = await loadCachedSession();
        if (!active || session?.user.id !== viewerId) throw new Error("Please sign in again.");
        let query = portal === true ? "portal=1" : `programId=${encodeURIComponent(programId)}`;
        if(financeRead) {
          if(portal!==false || !["billing-check","invoice-history","payment-standing","student-activity"].includes(financeRead.kind) || JSON.stringify(financeRead.body).length>4096) throw Error("Invalid account read.");
          query+=`&financeRead=${financeRead.kind}&payload=${encodeURIComponent(JSON.stringify(financeRead.body))}`;
        }
        const response = await fetch(`/api/mosques/${encodeURIComponent(slug)}/support-view/${encodeURIComponent(profileId)}?${query}`, { headers: { Authorization: `Bearer ${session.access_token}` }, cache: "no-store" });
        const body = await response.json();
        if (!active || source !== frame.current?.contentWindow) return;
        if (response.ok && portal && typeof body.profile?.full_name === "string") setName(body.profile.full_name);
        source.postMessage({ type: "madrasa:support-result", requestId, status: response.status, body },window.location.origin);
      } catch {
        if (active) source.postMessage({ type: "madrasa:support-result", requestId, status: 503, body: { error: "Account view unavailable. Close and try again." } },window.location.origin);
      }
    }
    const listener = (event: MessageEvent) => { void receive(event); };
    window.addEventListener("message",listener);
    return () => { active = false; window.removeEventListener("message",listener); };
  },[slug,profileId,viewerId]);
  if (typeof document === "undefined") return null;
  return createPortal(<div ref={container} role="dialog" aria-modal="true" aria-labelledby="support-view-title" tabIndex={-1} className="fixed inset-0 z-[2147483647] flex flex-col bg-white text-[#26323A] outline-none">
    <header className="shrink-0 border-b border-[#D6DCE0] bg-white px-4 pb-2 pt-[max(8px,env(safe-area-inset-top))]">
      <div className="flex items-center justify-between gap-3"><div className="min-w-0"><h1 id="support-view-title" className="break-words text-sm font-semibold">Viewing {name}</h1><p className="text-xs text-[#657178]">Read only</p></div><button type="button" onClick={exit} aria-label="Close account view" title="Close account view" className="press-feedback flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[#52616A] hover:bg-[#EEF2F3] active:bg-[#DCE3E6] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17624F]"><svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg></button></div>
    </header>
    <iframe ref={frame} tabIndex={0} title="Member portal, read only" sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" className="min-h-0 w-full flex-1 border-0" />
  </div>,document.body);
}
