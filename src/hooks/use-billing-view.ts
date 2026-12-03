"use client";
import { useCallback, useState, useSyncExternalStore } from "react";
import { billingViewKey, readBillingView, saveBillingView, type BillingView } from "@/lib/finance/billing-view-preference";
const changed = "madrasa:billing-view-changed";
const initialView = () => "simple" as const;

export function useBillingView(userId: string | undefined) {
  const [fallback, setFallback] = useState<{ userId: string | undefined; view: BillingView } | null>(null);
  const subscribe = useCallback((notify: () => void) => {
    const storageChanged = (event: StorageEvent) => { if (event.key === null || (userId && event.key === billingViewKey(userId))) notify(); };
    window.addEventListener("storage", storageChanged);
    window.addEventListener(changed, notify);
    return () => { window.removeEventListener("storage", storageChanged); window.removeEventListener(changed, notify); };
  }, [userId]);
  const snapshot = useCallback(() => {
    try { return readBillingView(userId, window.localStorage); }
    catch { return "simple" as const; }
  }, [userId]);
  const stored = useSyncExternalStore(subscribe, snapshot, initialView);
  const setView = (view: BillingView) => {
    let saved = false;
    try { saved = saveBillingView(userId, view, window.localStorage); } catch { /* Storage can be blocked. Keep this session usable. */ }
    setFallback(saved ? null : { userId, view });
    window.dispatchEvent(new Event(changed));
  };
  return { view: fallback && fallback.userId === userId ? fallback.view : stored, setView };
}
