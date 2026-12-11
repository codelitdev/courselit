"use client";

import type { NotificationEmailUnsubscribe } from "@courselit/api-contract";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { preferenceTitleKeys } from "@/components/notifications/learner-notifications";
import { publicApiPath, useSchoolId } from "@/components/school-context";
import {
  LearnerButton,
  LearnerHeader2,
  LearnerLink,
  LearnerText2,
} from "@/components/themed-page-builder";

type State =
  | { kind: "working" }
  | { kind: "unsubscribed"; result: NotificationEmailUnsubscribe }
  | { kind: "undoing"; result: NotificationEmailUnsubscribe }
  | { kind: "resubscribed"; result: NotificationEmailUnsubscribe }
  | {
      kind: "error";
      /** `invalid`: the link can't be used; `failed`: try again later. */
      reason: "invalid" | "failed";
      retry: "unsubscribe" | "undo";
      result?: NotificationEmailUnsubscribe;
    };

const SETTINGS_PATH = "/dashboard/account/notifications";

/**
 * What a notification email's unsubscribe link opens. It turns the email off
 * from the browser once the page has loaded (scanners that only fetch the
 * link change nothing), says what stopped, and offers an undo.
 */
export function PublicNotificationUnsubscribe({ token }: { token: string }) {
  const schoolId = useSchoolId();
  const t = useTranslations("blocks.notificationUnsubscribe");
  const tAccount = useTranslations("account");
  const [state, setState] = useState<State>({ kind: "working" });
  const started = useRef(false);
  const path = (action: "unsubscribe" | "resubscribe") =>
    publicApiPath(
      schoolId,
      `/notification-emails/${action}/${encodeURIComponent(token)}`,
    );

  async function unsubscribe() {
    setState({ kind: "working" });
    try {
      const response = await fetch(path("unsubscribe"), { method: "POST" });
      if (response.ok) {
        setState({
          kind: "unsubscribed",
          result: (await response.json()) as NotificationEmailUnsubscribe,
        });
        return;
      }
      setState({
        kind: "error",
        reason:
          response.status === 400 || response.status === 404 ? "invalid" : "failed",
        retry: "unsubscribe",
      });
    } catch {
      setState({ kind: "error", reason: "failed", retry: "unsubscribe" });
    }
  }

  async function undo(result: NotificationEmailUnsubscribe) {
    setState({ kind: "undoing", result });
    try {
      const response = await fetch(path("resubscribe"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          result.scope === "all" ? { types: result.changedTypes } : {},
        ),
      });
      if (response.ok) {
        setState({ kind: "resubscribed", result });
        return;
      }
      setState({ kind: "error", reason: "failed", retry: "undo", result });
    } catch {
      setState({ kind: "error", reason: "failed", retry: "undo", result });
    }
  }

  // Once, when the page has loaded in a browser.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per link
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void unsubscribe();
  }, []);

  const activity = (result: NotificationEmailUnsubscribe) => {
    const key =
      result.type && result.type in preferenceTitleKeys
        ? preferenceTitleKeys[result.type as keyof typeof preferenceTitleKeys]
        : null;
    return key ? tAccount(`notifications.types.${key}`) : null;
  };
  const settingsLink = <LearnerLink href={SETTINGS_PATH}>{t("settings")}</LearnerLink>;

  if (state.kind === "working") {
    return (
      <div className="flex flex-col gap-3">
        <LearnerHeader2>{t("title")}</LearnerHeader2>
        <LearnerText2 role="status">{t("working")}</LearnerText2>
      </div>
    );
  }
  if (state.kind === "error") {
    return (
      <div className="flex flex-col items-start gap-4">
        <LearnerHeader2>{t("title")}</LearnerHeader2>
        <LearnerText2 role="alert">{t(state.reason)}</LearnerText2>
        {state.reason === "failed" ? (
          <LearnerButton
            type="button"
            onClick={() =>
              state.retry === "undo" && state.result
                ? void undo(state.result)
                : void unsubscribe()
            }
          >
            {t("retry")}
          </LearnerButton>
        ) : null}
        {settingsLink}
      </div>
    );
  }
  const { result } = state;
  const label = activity(result);
  if (state.kind === "resubscribed") {
    return (
      <div className="flex flex-col items-start gap-4">
        <LearnerHeader2>{t("undoneTitle")}</LearnerHeader2>
        <LearnerText2 role="status">
          {label
            ? t("undoneType", { activity: label, school: result.schoolName })
            : t("undoneAll", { school: result.schoolName })}
        </LearnerText2>
        {settingsLink}
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-4">
      <LearnerHeader2>{t("doneTitle")}</LearnerHeader2>
      <LearnerText2 role="status">
        {label
          ? t("doneType", { activity: label, school: result.schoolName })
          : t("doneAll", { school: result.schoolName })}
      </LearnerText2>
      <LearnerText2>{t("appStill")}</LearnerText2>
      <div className="flex flex-wrap items-center gap-4">
        <LearnerButton
          type="button"
          variant="outline"
          disabled={state.kind === "undoing"}
          onClick={() => void undo(result)}
        >
          {state.kind === "undoing" ? t("undoing") : t("undo")}
        </LearnerButton>
        {settingsLink}
      </div>
    </div>
  );
}
