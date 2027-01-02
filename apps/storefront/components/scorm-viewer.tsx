"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import {
  LearnerButton as Button,
  LearnerText2,
} from "@/components/themed-page-builder";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import { requestJson } from "@/lib/request-json";
import { learnerHeaders } from "@/lib/school";
import {
  createScormApis,
  prepareScormState,
  scormLaunchUrl,
  type ScormState,
  setNestedValue,
} from "@/lib/scorm-runtime";
import { createScormSaves } from "@/lib/scorm-saves";

export function ScormViewer({
  productId,
  lessonId,
  launchUrl,
  objectives,
}: {
  productId: string;
  lessonId: string;
  launchUrl: string;
  /** IDs of the objectives the package's manifest declares. */
  objectives: string[];
}) {
  const t = useTranslations("course");
  const tLayout = useTranslations("layout");
  const errorText = useLearnerErrorMessage();
  const [isDataLoaded, setIsDataLoaded] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const scormState = useRef<ScormState>({ cmi: {} });
  const sessionActive = useRef(false);
  const objectivesRef = useRef(objectives);
  objectivesRef.current = objectives;
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const runtimeUrl = `/api/v1/learner/products/${encodeURIComponent(productId)}/lessons/${encodeURIComponent(lessonId)}/scorm/runtime`;

  // One per lesson, so unsaved values never go to the next lesson.
  const { saves, send } = useMemo(() => {
    const send = async (updates: Record<string, string>) => {
      const response = await fetch(runtimeUrl, {
        method: "POST",
        credentials: "include",
        headers: learnerHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ updates }),
      });
      return response.status;
    };
    return { saves: createScormSaves({ send }), send };
  }, [runtimeUrl]);

  const scheduleCommit = useCallback(() => {
    if (commitTimer.current) clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(() => {
      commitTimer.current = null;
      saves.flush();
    }, 500);
  }, [saves]);

  useEffect(() => {
    let active = true;
    setIsDataLoaded(false);
    setLoadError(null);
    void Promise.all([
      requestJson<unknown>(runtimeUrl),
      // A package still works without the learner's name.
      requestJson<{ id: string; name: string }>("/api/v1/learner/me").catch(() => null),
    ])
      .then(([loaded, learner]) => {
        if (!active) return;
        if (!loaded || typeof loaded !== "object" || Array.isArray(loaded)) {
          throw new TypeError("scorm_runtime_load_failed");
        }
        scormState.current = loaded as ScormState;
        prepareScormState(scormState.current, learner, objectivesRef.current);
        setIsDataLoaded(true);
      })
      // Starting without the saved progress would overwrite it with a new
      // attempt, so the lesson stays closed until the progress loads.
      .catch((caught) => {
        if (active) setLoadError(caught);
      });
    return () => {
      active = false;
    };
  }, [loadAttempt, runtimeUrl]);

  useEffect(() => {
    if (!isDataLoaded) return;
    const { api, api2004 } = createScormApis({
      state: scormState,
      pendingUpdates: saves.pending,
      session: sessionActive,
      flush: saves.flush,
      scheduleCommit,
    });
    (window as unknown as { API?: unknown }).API = api;
    (window as unknown as { API_1484_11?: unknown }).API_1484_11 = api2004;
    return () => {
      delete (window as unknown as { API?: unknown }).API;
      delete (window as unknown as { API_1484_11?: unknown }).API_1484_11;
    };
  }, [isDataLoaded, saves, scheduleCommit]);

  useEffect(() => {
    const onUnload = () => {
      if (saves.pending.size === 0) return;
      if (sessionActive.current) {
        setNestedValue(scormState.current, "cmi.core.exit", "suspend");
        saves.pending.set("cmi.core.exit", "suspend");
      }
      for (const updates of saves.unsaved()) {
        const body = new Blob([JSON.stringify({ updates })], { type: "application/json" });
        // Browsers cap how much beacons may carry; a request may still make it.
        if (!navigator.sendBeacon(runtimeUrl, body)) void send(updates).catch(() => {});
      }
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [runtimeUrl, saves, send]);

  const openInPopup = useCallback(() => {
    const url = scormLaunchUrl(productId, lessonId, launchUrl);
    window.open(url, "scorm_content", "width=1200,height=800,resizable=yes,scrollbars=yes");
  }, [launchUrl, lessonId, productId]);

  return (
    <div className="grid gap-4">
      <LearnerText2 className="text-muted-foreground">{t("scorm.launchHint")}</LearnerText2>
      {loadError ? <LearnerText2 role="alert">{errorText(loadError)}</LearnerText2> : null}
      <div className="flex flex-wrap gap-2">
        {loadError ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => setLoadAttempt((attempt) => attempt + 1)}
          >
            {tLayout("tryAgain")}
          </Button>
        ) : null}
        <Button type="button" onClick={openInPopup} disabled={!isDataLoaded}>
          {t("scorm.enter")}
        </Button>
      </div>
    </div>
  );
}
