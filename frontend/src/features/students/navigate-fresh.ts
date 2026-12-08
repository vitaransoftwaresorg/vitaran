"use client";

import { silenceLive } from "@/features/live/silence";

/**
 * Soft-nav to a roster/results page. One delayed refresh is enough for soft-cache
 * staleness — double refresh made every click feel like a full reload.
 */
export function navigateFresh(
  router: { push: (href: string) => void; refresh: () => void },
  href: string,
) {
  silenceLive(2_500);
  router.push(href);
  window.setTimeout(() => {
    router.refresh();
  }, 180);
}
