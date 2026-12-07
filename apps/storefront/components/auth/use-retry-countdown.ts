"use client";

import { useCallback, useEffect, useState } from "react";
import { secondsLeft } from "@/lib/rate-limit";

/**
 * A live countdown for a rate-limited action: `start(seconds)` after a 429,
 * then `remaining` ticks down each second and reaches 0 when the action may
 * be tried again.
 */
export function useRetryCountdown() {
  const [until, setUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === null) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= until) setUntil(null);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [until]);
  const start = useCallback((seconds: number) => {
    const current = Date.now();
    setNow(current);
    setUntil(current + seconds * 1000);
  }, []);
  const clear = useCallback(() => setUntil(null), []);
  return { remaining: secondsLeft(until, now), start, clear };
}
