"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { getResultRegradeStatusAction } from "./actions";

const POLL_MS = 3000;

const DEFAULT_MESSAGE = "OMR re-evaluation is going on. Please visit after some time.";

export type ResultRegradePortal = "admin" | "school" | "teacher" | "public";

/** Polls while sheets for this result’s test ID are being re-marked after a key change. */
export function ResultRegradeBanner({
  resultSetId,
  portal,
}: {
  resultSetId: string;
  portal: ResultRegradePortal;
}) {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const wasRegrading = useRef(false);

  useEffect(() => {
    let live = true;
    let timer: number | undefined;

    const poll = async () => {
      const result = await getResultRegradeStatusAction(resultSetId, portal);
      if (!live) return;
      if (result.ok && result.regrading) {
        wasRegrading.current = true;
        setMessage(result.message ?? DEFAULT_MESSAGE);
      } else {
        if (wasRegrading.current) {
          wasRegrading.current = false;
          router.refresh();
        }
        setMessage(null);
      }
      timer = window.setTimeout(poll, POLL_MS);
    };

    void poll();
    return () => {
      live = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [resultSetId, portal, router]);

  if (!message) return null;

  return (
    <div
      role="status"
      className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-950"
    >
      <p className="flex items-start gap-2 font-medium">
        <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" aria-hidden />
        <span>{message}</span>
      </p>
    </div>
  );
}
