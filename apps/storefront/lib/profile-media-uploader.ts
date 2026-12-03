"use client";

import type {
  LibraryMedia,
  MediaUploaderAdapters,
  MediaUploadMeta,
} from "@frontlit/media-uploader";
import { LEARNER_AVATAR_MAX_BYTES } from "@courselit/api-contract/learner-avatar";
import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import type { LearnerCommunityMedia } from "./community-media-uploader";
import { type MediaUploadAuthorization, uploadAuthorizedMedia } from "./media-upload";
import {
  learnerUploadErrorMessage,
  type UploadMessagesTranslator,
} from "./upload-errors";

type ProfileMediaDto = {
  id: string;
  schoolId: string;
  canonicalUrl: string;
  thumbnailUrl: string | null;
  fileName: string;
  mimeType: string;
  byteSize: number;
  width: number | null;
  height: number | null;
  kind: "image";
  category: "library" | "user_uploads";
  altText: string;
  caption: string;
  accessPolicy: "public";
  status: "active" | "deleting";
  usageCount: number;
  createdAt: string;
  updatedAt: string;
};

export type LearnerAvatarMedia = LearnerCommunityMedia & LibraryMedia;

function mediaFromApi(item: ProfileMediaDto): LearnerAvatarMedia {
  return {
    ...item,
    url: item.canonicalUrl,
    alt: item.altText || null,
    title: item.caption || null,
  };
}

async function throwResponseError(
  response: Response,
  fallback: string,
  reasonMessages: Record<string, string>,
  t: UploadMessagesTranslator,
): Promise<void> {
  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as {
    message?: unknown;
    details?: { reason?: unknown };
  } | null;
  const reason = typeof body?.details?.reason === "string" ? body.details.reason : "";
  throw new Error(
    reasonMessages[reason] ?? learnerUploadErrorMessage(response.status, reason, fallback, t),
  );
}

export function useLearnerProfileMediaUploader(): MediaUploaderAdapters<LearnerAvatarMedia> {
  const uploadT = useTranslations("editor");
  const t = useTranslations("account.profilePhotoUpload");
  const text = useMemo(
    () => ({
      reasons: {
        file_too_large: t("tooLarge", { size: LEARNER_AVATAR_MAX_BYTES / (1024 * 1024) }),
        unsupported_avatar_type: t("unsupportedType"),
      } as Record<string, string>,
      authorizeError: t("authorizeError"),
      registerError: t("registerError"),
      defaultAlt: t("defaultAlt"),
    }),
    [t],
  );
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const uploadMedia = useCallback(
    async (file: File, meta: MediaUploadMeta) => {
      setIsUploading(true);
      setUploadProgress(0);
      try {
        const authorizationResponse = await fetch(
          "/api/v1/learner/profile-media/upload-authorizations",
          {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              fileName: meta.fileName || file.name,
              mimeType: meta.mimeType || file.type || "application/octet-stream",
              byteSize: file.size,
            }),
          },
        );
        await throwResponseError(
          authorizationResponse,
          text.authorizeError,
          text.reasons,
          uploadT,
        );
        const authorization =
          (await authorizationResponse.json()) as MediaUploadAuthorization;
        const uploadId = await uploadAuthorizedMedia(file, authorization, {
          accessPolicy: "public",
          onProgress: setUploadProgress,
          t: uploadT,
        });
        const finalizedResponse = await fetch("/api/v1/learner/profile-media", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            uploadId,
            altText: (meta.alt ?? text.defaultAlt).slice(0, 1_000),
            caption: (meta.title ?? "").slice(0, 2_000),
          }),
        });
        await throwResponseError(finalizedResponse, text.registerError, text.reasons, uploadT);
        return mediaFromApi((await finalizedResponse.json()) as ProfileMediaDto);
      } finally {
        setIsUploading(false);
      }
    },
    [text, uploadT],
  );

  return useMemo(
    () => ({ uploadMedia, isUploading, uploadProgress }),
    [isUploading, uploadMedia, uploadProgress],
  );
}
