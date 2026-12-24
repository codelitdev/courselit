"use client";

import type {
  ExportContactDataResult,
  LearnerAccountDeletionRequest,
} from "@courselit/api-contract";
import { Download, Undo2, UserX } from "lucide-react";
import { useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import {
  LearnerButton as Button,
  LearnerAlertDialog,
  LearnerAlertDialogAction,
  LearnerAlertDialogCancel,
  LearnerAlertDialogContent,
  LearnerAlertDialogDescription,
  LearnerAlertDialogFooter,
  LearnerAlertDialogHeader,
  LearnerAlertDialogTitle,
  LearnerHeader2,
  LearnerLabel,
  LearnerSeparator,
  LearnerText2,
  LearnerCard as PageCard,
  LearnerCardContent as PageCardContent,
} from "@/components/themed-page-builder";
import { base64ToBytes, canRemindAboutDeletion, saveFile } from "@/lib/learner-data";
import { RequestError, requestJson } from "@/lib/request-json";

/**
 * The learner's own data: download a copy, or ask the school to delete the
 * account. Deletion is a request; the school's team removes the account.
 */
export function LearnerDataPrivacy({
  initialDeletionRequestedAt,
}: {
  initialDeletionRequestedAt: string | null;
}) {
  const t = useTranslations("account.dataPrivacy");
  const format = useFormatter();
  const [downloading, setDownloading] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [deletionRequestedAt, setDeletionRequestedAt] = useState(
    initialDeletionRequestedAt,
  );
  const [confirming, setConfirming] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  async function download() {
    setDownloading(true);
    setDownloaded(false);
    setDownloadError(null);
    try {
      const result = await requestJson<ExportContactDataResult>(
        "/api/v1/learner/me/data-export",
        { method: "POST", body: JSON.stringify({ format: "zip" }) },
      );
      if (!result.contentBase64) throw new Error("missing_archive");
      saveFile({
        fileName: result.fileName,
        contentType: result.contentType,
        bytes: base64ToBytes(result.contentBase64),
      });
      setDownloaded(true);
    } catch (error) {
      setDownloadError(
        error instanceof RequestError && error.status === 429
          ? t("downloadRateLimited")
          : t("downloadError"),
      );
    } finally {
      setDownloading(false);
    }
  }

  async function requestDeletion() {
    setRequesting(true);
    setRequestError(null);
    try {
      const result = await requestJson<LearnerAccountDeletionRequest>(
        "/api/v1/learner/me/deletion-request",
        { method: "POST", body: JSON.stringify({}) },
      );
      setDeletionRequestedAt(result.deletionRequestedAt);
    } catch (error) {
      setRequestError(
        error instanceof RequestError && error.status === 409
          ? t("requestOwnerError")
          : error instanceof RequestError && error.status === 429
            ? t("requestRateLimited")
            : t("requestError"),
      );
    } finally {
      setRequesting(false);
    }
  }

  async function cancelRequest() {
    setCancelling(true);
    setRequestError(null);
    try {
      const result = await requestJson<LearnerAccountDeletionRequest>(
        "/api/v1/learner/me/deletion-request",
        { method: "DELETE", body: JSON.stringify({}) },
      );
      setDeletionRequestedAt(result.deletionRequestedAt);
    } catch {
      setRequestError(t("cancelError"));
    } finally {
      setCancelling(false);
    }
  }

  const canRequest = canRemindAboutDeletion(deletionRequestedAt);
  const busy = requesting || cancelling;

  return (
    <PageCard aria-labelledby="your-data-title">
      <PageCardContent className="grid gap-5">
        <div>
          <LearnerText2 className="text-muted-foreground">{t("eyebrow")}</LearnerText2>
          <LearnerHeader2 id="your-data-title">{t("title")}</LearnerHeader2>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="grid max-w-prose gap-1">
            <LearnerLabel>{t("downloadTitle")}</LearnerLabel>
            <LearnerText2 className="text-muted-foreground">
              {t("downloadBody")}
            </LearnerText2>
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={downloading}
            onClick={() => void download()}
          >
            <Download />
            {downloading ? t("preparing") : t("download")}
          </Button>
        </div>
        {downloaded ? (
          <LearnerText2 className="text-muted-foreground">
            {t("downloaded")}
          </LearnerText2>
        ) : null}
        {downloadError ? (
          <LearnerText2 className="text-destructive">{downloadError}</LearnerText2>
        ) : null}

        <LearnerSeparator />

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="grid max-w-prose gap-1">
            <LearnerLabel>{t("deleteTitle")}</LearnerLabel>
            {deletionRequestedAt ? (
              <LearnerText2 className="text-muted-foreground">
                {t("requestedBody", {
                  date: format.dateTime(new Date(deletionRequestedAt), {
                    dateStyle: "long",
                  }),
                })}
              </LearnerText2>
            ) : (
              <LearnerText2 className="text-muted-foreground">
                {t("deleteBody")}
              </LearnerText2>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {deletionRequestedAt ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void cancelRequest()}
              >
                <Undo2 />
                {cancelling ? t("cancelling") : t("cancelRequest")}
              </Button>
            ) : null}
            {canRequest ? (
              <Button
                type="button"
                variant={deletionRequestedAt ? "outline" : "destructive"}
                disabled={busy}
                onClick={() => {
                  setRequestError(null);
                  if (deletionRequestedAt) void requestDeletion();
                  else setConfirming(true);
                }}
              >
                <UserX />
                {requesting
                  ? t("sending")
                  : deletionRequestedAt
                    ? t("sendReminder")
                    : t("requestDeletion")}
              </Button>
            ) : null}
          </div>
        </div>
        {requestError ? (
          <LearnerText2 className="text-destructive">{requestError}</LearnerText2>
        ) : null}

        <LearnerAlertDialog open={confirming} onOpenChange={setConfirming}>
          <LearnerAlertDialogContent>
            <LearnerAlertDialogHeader>
              <LearnerAlertDialogTitle>{t("confirmTitle")}</LearnerAlertDialogTitle>
              <LearnerAlertDialogDescription>
                {t("confirmBody")}
              </LearnerAlertDialogDescription>
            </LearnerAlertDialogHeader>
            <LearnerAlertDialogFooter>
              <Button asChild variant="outline">
                <LearnerAlertDialogCancel>
                  {t("confirmCancel")}
                </LearnerAlertDialogCancel>
              </Button>
              <Button asChild variant="destructive">
                <LearnerAlertDialogAction onClick={() => void requestDeletion()}>
                  {t("requestDeletion")}
                </LearnerAlertDialogAction>
              </Button>
            </LearnerAlertDialogFooter>
          </LearnerAlertDialogContent>
        </LearnerAlertDialog>
      </PageCardContent>
    </PageCard>
  );
}
