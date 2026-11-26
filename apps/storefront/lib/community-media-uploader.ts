"use client";

import type {
  LibraryMedia,
  MediaUploaderAdapters,
  MediaUploadMeta,
} from "@frontlit/media-uploader";
import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { type MediaUploadAuthorization, uploadAuthorizedMedia } from "./media-upload";
import {
  learnerUploadErrorMessage,
  type UploadMessagesTranslator,
} from "./upload-errors";

export type LearnerCommunityMediaRecord = {
  id: string;
  schoolId: string;
  canonicalUrl: string;
  thumbnailUrl: string | null;
  fileName: string;
  mimeType: string;
  byteSize: number;
  kind: "image" | "video" | "audio" | "document" | "other";
  category: "library" | "user_uploads";
  altText: string;
  caption: string;
  accessPolicy: "public" | "private";
  status: "active" | "deleting";
  usageCount: number;
  createdAt: string;
  updatedAt: string;
};

export type LearnerCommunityMedia = LearnerCommunityMediaRecord &
  LibraryMedia & {
    url: string;
    thumbnailUrl: string | null;
    alt: string | null;
    title: string | null;
  };

function mediaFromApi(item: LearnerCommunityMediaRecord): LearnerCommunityMedia {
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
  t: UploadMessagesTranslator,
): Promise<void> {
  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as {
    details?: { reason?: unknown };
  } | null;
  const reason = typeof body?.details?.reason === "string" ? body.details.reason : "";
  throw new Error(learnerUploadErrorMessage(response.status, reason, fallback, t));
}

export function useLearnerCommunityMediaUploader(): MediaUploaderAdapters<LearnerCommunityMedia> {
  const t = useTranslations("editor");
  const tm = useTranslations("community.media");
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const uploadMedia = useCallback(
    async (file: File, meta: MediaUploadMeta) => {
      setIsUploading(true);
      setUploadProgress(0);
      try {
        const authorizationResponse = await fetch(
          "/api/v1/learner/community-media/upload-authorizations",
          {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              fileName: meta.fileName || file.name,
              mimeType: meta.mimeType || file.type || "application/octet-stream",
              byteSize: file.size,
              accessPolicy: "private",
            }),
          },
        );
        await throwResponseError(
          authorizationResponse,
          tm("authorizeFailed"),
          t,
        );
        const authorization =
          (await authorizationResponse.json()) as MediaUploadAuthorization;
        const uploadId = await uploadAuthorizedMedia(file, authorization, {
          accessPolicy: "private",
          onProgress: setUploadProgress,
          t,
        });
        const finalizedResponse = await fetch("/api/v1/learner/community-media", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            uploadId,
            altText: (meta.alt ?? "").slice(0, 1000),
            caption: (meta.title ?? "").slice(0, 2000),
            accessPolicy: "private",
          }),
        });
        await throwResponseError(
          finalizedResponse,
          tm("registerFailed"),
          t,
        );
        return mediaFromApi(
          (await finalizedResponse.json()) as LearnerCommunityMediaRecord,
        );
      } finally {
        setIsUploading(false);
      }
    },
    [t, tm],
  );
  const listMedia = useCallback(
    async (query: string) => {
      const params = new URLSearchParams({ limit: "50" });
      if (query.trim()) params.set("search", query.trim());
      const response = await fetch(`/api/v1/learner/community-media?${params}`, {
        credentials: "include",
        cache: "no-store",
      });
      await throwResponseError(response, tm("loadFailed"), t);
      const body = (await response.json()) as { items?: LearnerCommunityMediaRecord[] };
      return (body.items ?? []).map(mediaFromApi);
    },
    [t, tm],
  );

  return useMemo(
    () => ({ uploadMedia, listMedia, isUploading, uploadProgress }),
    [isUploading, listMedia, uploadMedia, uploadProgress],
  );
}
