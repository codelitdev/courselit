"use client";

import type {
  ExportContactDataResult,
  LearnerAccountDeletionRequest,
} from "@courselit/api-contract";
import { Download, Undo2, UserX } from "lucide-react";
import { useState } from "react";
import {
  LearnerAlertDialog,
  LearnerAlertDialogAction,
  LearnerAlertDialogCancel,
  LearnerAlertDialogContent,
  LearnerAlertDialogDescription,
  LearnerAlertDialogFooter,
  LearnerAlertDialogHeader,
  LearnerAlertDialogTitle,
  LearnerButton as Button,
  LearnerHeader2,
  LearnerLabel,
  LearnerCard as PageCard,
  LearnerCardContent as PageCardContent,
  LearnerSeparator,
  LearnerText2,
} from "@/components/themed-page-builder";
import {
  base64ToBytes,
  canRemindAboutDeletion,
  formatRequestDate,
  saveFile,
} from "@/lib/learner-data";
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
          ? "You've downloaded your data several times in the last hour. Try again later."
          : "Unable to prepare your data. Try again.",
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
          ? "You own this school, so your account can't be deleted. Transfer ownership first."
          : "Unable to send your request. Try again.",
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
      setRequestError("Unable to cancel your request. Try again.");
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
          <LearnerText2 className="text-muted-foreground">Privacy</LearnerText2>
          <LearnerHeader2 id="your-data-title">Your data</LearnerHeader2>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="grid max-w-prose gap-1">
            <LearnerLabel>Download your data</LearnerLabel>
            <LearnerText2 className="text-muted-foreground">
              Get a copy of everything this school holds about you, such as your
              profile, purchases, progress, community posts and emails. It downloads as
              a zip with a JSON file and a spreadsheet for each list.
            </LearnerText2>
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={downloading}
            onClick={() => void download()}
          >
            <Download />
            {downloading ? "Preparing…" : "Download data"}
          </Button>
        </div>
        {downloaded ? (
          <LearnerText2 className="text-muted-foreground">
            Your data has been downloaded.
          </LearnerText2>
        ) : null}
        {downloadError ? (
          <LearnerText2 className="text-destructive">{downloadError}</LearnerText2>
        ) : null}

        <LearnerSeparator />

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="grid max-w-prose gap-1">
            <LearnerLabel>Delete your account</LearnerLabel>
            {deletionRequestedAt ? (
              <LearnerText2 className="text-muted-foreground">
                You asked for your account to be deleted on{" "}
                {formatRequestDate(deletionRequestedAt)}. The school has been told and
                will remove your account and personal data. You can keep using your
                account until then. Changed your mind? Cancel the request and the school
                will be told.
              </LearnerText2>
            ) : (
              <LearnerText2 className="text-muted-foreground">
                Ask the school to delete your account and personal data. You keep access
                until they do. Records of your payments that the law requires them to
                keep stay, without your name.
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
                {cancelling ? "Cancelling…" : "Cancel request"}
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
                  ? "Sending…"
                  : deletionRequestedAt
                    ? "Send a reminder"
                    : "Request deletion"}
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
              <LearnerAlertDialogTitle>
                Ask to delete your account?
              </LearnerAlertDialogTitle>
              <LearnerAlertDialogDescription>
                The school will be told. Once they delete your account, you lose your
                courses, communities, progress and certificates, and this can't be
                undone. Download your data first if you want a copy.
              </LearnerAlertDialogDescription>
            </LearnerAlertDialogHeader>
            <LearnerAlertDialogFooter>
              <Button asChild variant="outline">
                <LearnerAlertDialogCancel>Cancel</LearnerAlertDialogCancel>
              </Button>
              <Button asChild variant="destructive">
                <LearnerAlertDialogAction onClick={() => void requestDeletion()}>
                  Request deletion
                </LearnerAlertDialogAction>
              </Button>
            </LearnerAlertDialogFooter>
          </LearnerAlertDialogContent>
        </LearnerAlertDialog>
      </PageCardContent>
    </PageCard>
  );
}
