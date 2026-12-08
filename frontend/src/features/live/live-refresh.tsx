"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { isLiveSilenced, silenceLive } from "./silence";
import { useLiveContent, type LiveContentKind } from "./use-live-content";

export type { LiveContentKind };

/** Coalesce bursty SSE so soft-nav isn't fighting RSC refreshes. */
const LIVE_DEBOUNCE_MS = 1_200;
/** Min gap between router.refresh calls from live events. */
const REFRESH_COOLDOWN_MS = 2_500;
/** Keep live quiet while the operator is clicking through folders. */
const NAV_SILENCE_MS = 2_500;

/**
 * Which live kinds matter for the current route — unrelated events skip RSC refresh.
 * Layout still receives all kinds via SSE; we just don't re-render the whole page.
 */
function kindsForPath(pathname: string): Set<LiveContentKind> | "all" {
  if (pathname.includes("/results")) {
    return new Set(["results", "students", "sections", "schools"]);
  }
  if (pathname.includes("/answer-keys") || pathname.includes("/school-keys")) {
    return new Set(["answer-keys", "objections", "schools", "sections"]);
  }
  if (pathname.includes("/students") || pathname.includes("/classes")) {
    return new Set(["students", "sections", "schools", "programs"]);
  }
  if (pathname.includes("/teachers") || pathname.includes("/teachers-resources")) {
    return new Set(["teachers", "sections", "schools", "programs", "teacher-resources"]);
  }
  if (pathname.includes("/schools")) {
    return new Set(["schools", "programs", "sections"]);
  }
  if (pathname.includes("/scan") || pathname.includes("/omr")) {
    return new Set(["results", "answer-keys"]);
  }
  if (pathname.includes("/subject-reports")) {
    return new Set(["results", "students", "schools"]);
  }
  if (pathname.includes("/settings")) {
    return new Set(["settings"]);
  }
  return "all";
}

/**
 * Re-renders the page when matching content changes on another session
 * (admin / school / teacher), so lists and details update without a manual refresh.
 */
export function LiveRefresh({
  kind = "all",
  path,
}: {
  kind?: LiveContentKind | "all";
  /** Override SSE path (e.g. `/admin/live` on the admin panel). */
  path?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const busyUntil = useRef(0);
  const queued = useRef(false);
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  // Soft-nav between sections — don't let SSE refresh win the race.
  useEffect(() => {
    silenceLive(NAV_SILENCE_MS);
  }, [pathname]);

  // Capture in-app link clicks early so the first Flight fetch isn't stacked with refresh.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = (event.target as Element | null)?.closest("a[href]");
      if (!target) return;
      const href = target.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) {
        return;
      }
      if (/^(https?:|\/\/)/i.test(href) && !href.startsWith(window.location.origin)) return;
      silenceLive(NAV_SILENCE_MS);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  const refresh = useCallback(() => {
    if (isLiveSilenced()) return;
    const now = Date.now();
    if (now < busyUntil.current) {
      queued.current = true;
      return;
    }
    busyUntil.current = now + REFRESH_COOLDOWN_MS;
    queued.current = false;
    router.refresh();
    window.setTimeout(() => {
      if (queued.current && !isLiveSilenced()) refresh();
    }, REFRESH_COOLDOWN_MS);
  }, [router]);

  useLiveContent(
    kind,
    (payload) => {
      // Settings (maintenance / public toggles) are handled by PortalMaintenanceGate
      // and usePublicSettings — refreshing RSC here races into 503s under maintenance.
      if (payload?.kind === "settings") return;
      const allowed = kindsForPath(pathnameRef.current);
      if (allowed !== "all" && payload?.kind && !allowed.has(payload.kind)) return;
      refresh();
    },
    path,
    LIVE_DEBOUNCE_MS,
  );

  return null;
}
