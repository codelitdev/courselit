"use client";

import { learnerSchema } from "@courselit/api-contract";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import type { z } from "zod";
import { LearnerButton, LearnerText2 } from "@/components/themed-page-builder";
import { writeSignedInHint } from "@/lib/header-account";
import { loadLearnerSession } from "@/lib/learner-session-load";
import { requestJson } from "@/lib/request-json";
import { clearLearnerIdentityLink } from "@/lib/school";

export type LearnerSession = z.infer<typeof learnerSchema>;

type LearnerSessionState = {
  learner: LearnerSession | null;
  checking: boolean;
};

const LearnerSessionContext = createContext<LearnerSessionState | null>(null);

function isCoursePreviewPath(pathname: string) {
  if (!pathname.startsWith("/dashboard/courses/")) return false;
  const search = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  return Boolean(search.get("preview") ?? hash.get("preview"));
}

export function LearnerSessionProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const t = useTranslations();
  const [learner, setLearner] = useState<LearnerSession | null>(null);
  const [checking, setChecking] = useState(true);
  /** The server couldn't say who is signed in, even after retrying. */
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<boolean | null>(null);
  const requestedRef = useRef(false);

  useEffect(() => {
    setPreview(isCoursePreviewPath(pathname));
  }, [pathname]);

  useEffect(() => {
    if (preview === null) return;

    if (preview) {
      requestedRef.current = false;
      setLearner(null);
      setChecking(false);
      return;
    }

    if (requestedRef.current) return;
    requestedRef.current = true;

    let active = true;
    setChecking(true);
    void loadLearnerSession(() => requestJson<LearnerSession>("/api/v1/learner/me")).then(
      (outcome) => {
        if (!active) return;
        if (outcome.status === "signed_in") {
          clearLearnerIdentityLink();
          writeSignedInHint(true);
          setLearner(outcome.learner);
        } else {
          setLearner(null);
          if (outcome.status === "signed_out") writeSignedInHint(false);
          else setUnavailable(true);
        }
        setChecking(false);
      },
    );

    return () => {
      active = false;
    };
  }, [attempt, preview]);

  function retry() {
    requestedRef.current = false;
    setUnavailable(false);
    setChecking(true);
    setAttempt((current) => current + 1);
  }

  useEffect(() => {
    if (preview || checking || learner || unavailable) return;
    const next = `${window.location.pathname}${window.location.search}`;
    router.replace(`/login?next=${encodeURIComponent(next)}`);
  }, [checking, learner, preview, router, unavailable]);

  if (unavailable && !preview) {
    return (
      <div className="mx-auto grid max-w-md justify-items-center gap-4 px-4 py-16 text-center">
        <LearnerText2 role="alert">{t("errors.network")}</LearnerText2>
        <LearnerButton type="button" onClick={retry}>
          {t("layout.tryAgain")}
        </LearnerButton>
      </div>
    );
  }

  return (
    <LearnerSessionContext.Provider value={{ learner, checking }}>
      {children}
    </LearnerSessionContext.Provider>
  );
}

export function useLearnerSessionState(): LearnerSessionState {
  const state = useContext(LearnerSessionContext);
  if (!state) {
    throw new Error("useLearnerSessionState must be used under LearnerSessionProvider");
  }
  return state;
}
