"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import {
  LearnerButton as Button,
  LearnerText2,
} from "@/components/themed-page-builder";
import { learnerHeaders } from "@/lib/school";
import {
  createScormApis,
  getNestedValue,
  type ScormState,
  setNestedValue,
} from "@/lib/scorm-runtime";

export function ScormViewer({
  productId,
  lessonId,
  launchUrl,
}: {
  productId: string;
  lessonId: string;
  launchUrl: string;
}) {
  const t = useTranslations("course");
  const [isDataLoaded, setIsDataLoaded] = useState(false);
  const scormState = useRef<ScormState>({ cmi: {} });
  const pendingUpdates = useRef<Map<string, string>>(new Map());
  const sessionActive = useRef(false);
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const runtimeUrl = `/api/v1/learner/products/${encodeURIComponent(productId)}/lessons/${encodeURIComponent(lessonId)}/scorm/runtime`;

  const forceFlush = useCallback(async () => {
    if (pendingUpdates.current.size === 0) return;
    const updates = Object.fromEntries(pendingUpdates.current);
    pendingUpdates.current.clear();
    try {
      const response = await fetch(runtimeUrl, {
        method: "POST",
        credentials: "include",
        headers: learnerHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ updates }),
      });
      if (!response.ok) throw new Error("scorm_runtime_save_failed");
    } catch {
      for (const [key, value] of Object.entries(updates)) {
        pendingUpdates.current.set(key, value);
      }
    }
  }, [runtimeUrl]);

  const scheduleCommit = useCallback(() => {
    if (commitTimer.current) clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(() => {
      commitTimer.current = null;
      void forceFlush();
    }, 500);
  }, [forceFlush]);

  useEffect(() => {
    let active = true;
    void fetch(runtimeUrl, {
      credentials: "include",
      cache: "no-store",
      headers: learnerHeaders(),
    })
      .then(async (response) => {
        if (!active) return;
        if (response.ok) {
          const loaded = (await response.json()) as unknown;
          if (loaded && typeof loaded === "object" && !Array.isArray(loaded)) {
            scormState.current = loaded as ScormState;
          }
        }
        const hasSuspend = Boolean(
          getNestedValue(scormState.current, "cmi.suspend_data") ??
            getNestedValue(scormState.current, "cmi.core.suspend_data"),
        );
        const entry = hasSuspend ? "resume" : "ab-initio";
        setNestedValue(scormState.current, "cmi.core.entry", entry);
        setNestedValue(scormState.current, "cmi.core.lesson_mode", "normal");
        setNestedValue(scormState.current, "cmi.core.credit", "credit");
        setNestedValue(scormState.current, "cmi.entry", entry);
        setNestedValue(scormState.current, "cmi.mode", "normal");
        setNestedValue(scormState.current, "cmi.credit", "credit");
        if (!getNestedValue(scormState.current, "cmi.core.lesson_status")) {
          setNestedValue(scormState.current, "cmi.core.lesson_status", "not attempted");
        }
        if (!getNestedValue(scormState.current, "cmi.completion_status")) {
          setNestedValue(scormState.current, "cmi.completion_status", "unknown");
        }
        setIsDataLoaded(true);
      })
      .catch(() => {
        if (active) setIsDataLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [runtimeUrl]);

  useEffect(() => {
    if (!isDataLoaded) return;
    const { api, api2004 } = createScormApis({
      state: scormState,
      pendingUpdates: pendingUpdates.current,
      session: sessionActive,
      flush: () => void forceFlush(),
      scheduleCommit,
    });
    (window as unknown as { API?: unknown }).API = api;
    (window as unknown as { API_1484_11?: unknown }).API_1484_11 = api2004;
    return () => {
      delete (window as unknown as { API?: unknown }).API;
      delete (window as unknown as { API_1484_11?: unknown }).API_1484_11;
    };
  }, [forceFlush, isDataLoaded, scheduleCommit]);

  useEffect(() => {
    const onUnload = () => {
      if (!sessionActive.current || pendingUpdates.current.size === 0) return;
      setNestedValue(scormState.current, "cmi.core.exit", "suspend");
      pendingUpdates.current.set("cmi.core.exit", "suspend");
      const body = new Blob(
        [JSON.stringify({ updates: Object.fromEntries(pendingUpdates.current) })],
        { type: "application/json" },
      );
      navigator.sendBeacon(runtimeUrl, body);
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [runtimeUrl]);

  const openInPopup = useCallback(() => {
    const contentPath = launchUrl
      .split("/")
      .filter(Boolean)
      .map((part) => encodeURIComponent(part))
      .join("/");
    const url = `/api/scorm/products/${encodeURIComponent(productId)}/lessons/${encodeURIComponent(lessonId)}/content/${contentPath}`;
    window.open(url, "scorm_content", "width=1200,height=800,resizable=yes,scrollbars=yes");
  }, [launchUrl, lessonId, productId]);

  return (
    <div className="grid gap-4">
      <LearnerText2 className="text-muted-foreground">{t("scorm.launchHint")}</LearnerText2>
      <div>
        <Button type="button" onClick={openInPopup} disabled={!isDataLoaded}>
          {t("scorm.enter")}
        </Button>
      </div>
    </div>
  );
}
