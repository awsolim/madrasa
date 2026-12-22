"use client";
import { useEffect, useState, type ComponentType } from "react";
import { createSupportPortalClient, SUPPORT_READ_ONLY } from "@/lib/support-view/portal-client";
import { installSupportPortal } from "@/lib/support-view/portal-runtime";
import type { PortalBundle } from "@/lib/support-view/portal-types";

// Parent authenticates each GET and returns authorized data, never credentials.
export function readSupportParent(portal: boolean, programId?: string, financeRead?: {kind:string;body:unknown}): Promise<Response> {
  return new Promise((resolve,reject) => {
    const requestId = crypto.randomUUID();
    const timeout = setTimeout(() => { cleanup(); reject(new Error("Account view timed out. Close and try again.")); },45_000);
    function receive(event: MessageEvent) {
      if (event.source !== window.parent || event.origin !== window.location.origin || event.data?.type !== "madrasa:support-result" || event.data.requestId !== requestId) return;
      cleanup(); resolve(Response.json(event.data.body,{ status: event.data.status }));
    }
    function cleanup() { clearTimeout(timeout); window.removeEventListener("message",receive); }
    window.addEventListener("message",receive);
    window.parent.postMessage({ type: "madrasa:support-read", requestId, portal, programId, financeRead },window.location.origin);
  });
}

export function SupportPortalFrame({ slug }: { slug: string; profileId: string }) {
  const [Screen,setScreen] = useState<ComponentType<{ slug: string }> | null>(null);
  const [error,setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void (async () => {
      if (window.parent === window) throw new Error("Open this view from the admin Members page.");
      const response = await readSupportParent(true);
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Account unavailable.");
      if (!active) return;
      const values = new Map<string,string>();
      // No portal cache or device preference can touch real browser storage.
      const memoryStorage = { get length() { return values.size; }, key: (index: number) => [...values.keys()][index] ?? null,
        getItem: (key: string) => values.get(key) ?? null, setItem: (key: string,value: string) => { values.set(key,String(value)); },
        removeItem: (key: string) => { values.delete(key); }, clear: () => values.clear() };
      Object.defineProperty(window,"localStorage",{ configurable: true, value: memoryStorage });
      Object.defineProperty(window,"sessionStorage",{ configurable: true, value: memoryStorage });
      installSupportPortal({ slug, client: createSupportPortalClient(body as PortalBundle,slug) });
      window.fetch = async (input,init) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url,window.location.href);
        const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
        const payments = /^\/api\/programs\/([a-f0-9-]{36})\/payments$/.exec(url.pathname);
        const finance = /^\/api\/programs\/([a-f0-9-]{36})\/finance\/(billing-check|invoice-history|payment-standing)$/.exec(url.pathname);
        const activity = /^\/api\/programs\/([a-f0-9-]{36})\/student-activity$/.exec(url.pathname);
        if(body.profile?.account_type === "teacher" && url.origin === window.location.origin && method === "POST" && activity) {
          return readSupportParent(false,activity[1],{kind:"student-activity",body:typeof init?.body === "string"?JSON.parse(init.body):{}});
        }
        if(body.profile?.account_type === "teacher" && url.origin === window.location.origin && method === "POST" && finance) {
          const payload=typeof init?.body === "string"?JSON.parse(init.body):{};
          return readSupportParent(false,finance[1],{kind:finance[2],body:payload});
        }
        if (url.origin === window.location.origin && method === "GET" && payments) return readSupportParent(false,payments[1]);
        return Response.json({ error: SUPPORT_READ_ONLY },{ status: 403 });
      };
      const screens = await import("@/components/data/support-portal-screens");
      if (active) setScreen(() => body.profile?.account_type === "teacher" ? screens.SupportTeacherScreens : screens.SupportPortalScreens);
    })().catch(e => { if (active) setError(e instanceof Error ? e.message : "Account unavailable."); });
    return () => { active = false; };
  },[slug]);
  if (error) return <p role="alert" className="p-5 text-sm text-[#9D2E23]">{error}</p>;
  return Screen ? <Screen slug={slug} /> : <div role="status" className="flex items-center justify-center gap-3 py-16 text-sm text-[#52616A]"><span className="h-5 w-5 animate-spin rounded-full border-2 border-[#D6DCE0] border-t-[#17624F]" />Loading member portal…</div>;
}
