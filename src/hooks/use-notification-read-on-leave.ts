"use client";
import { useEffect, useMemo, type RefObject } from "react";
import { createNotificationReadVisit } from "@/lib/notifications/read-on-leave";

export function useNotificationReadOnLeave({ active, paused, root, content, onLeave }: {
  active: boolean;
  paused: boolean;
  root: RefObject<HTMLDivElement | null>;
  content: unknown;
  onLeave: (keys: string[]) => void;
}) {
  const visit = useMemo(() => createNotificationReadVisit(onLeave), [onLeave]);
  useEffect(() => {
    const token = visit.connect(active && document.visibilityState === "visible");
    const visibility = () => visit.show(active && document.visibilityState === "visible");
    const pageHide = () => visit.leave();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", pageHide);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", pageHide);
      visit.disconnect(token);
    };
  }, [active, visit]);
  useEffect(() => {
    if (!active || paused || !root.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => {
      if (document.visibilityState !== "visible") return;
      for (const entry of entries) {
        if (!entry.isIntersecting || entry.intersectionRatio <= 0) continue;
        const key = (entry.target as HTMLElement).dataset.notificationKey;
        if (key) visit.displayed(key);
      }
    }, { threshold: [0, 0.25] });
    const observeRows = () => root.current?.querySelectorAll<HTMLElement>("[data-notification-key]").forEach(row => observer.observe(row));
    const visibleAgain = () => {
      if (document.visibilityState !== "visible") return;
      observer.disconnect();
      observeRows();
    };
    observeRows();
    document.addEventListener("visibilitychange", visibleAgain);
    return () => { observer.disconnect(); document.removeEventListener("visibilitychange", visibleAgain); };
  }, [active, paused, root, content, visit]);
}
