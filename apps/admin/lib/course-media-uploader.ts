"use client";

import type {
  LibraryMedia,
  MediaUploaderAdapters,
  MediaUploadMeta,
  UnsplashSearchResult,
} from "@frontlit/media-uploader";
import { matchesMime } from "@frontlit/media-uploader";
import { useCallback, useMemo, useState } from "react";
import { formatBytes } from "@/components/settings/usage-meters";
import { brandingImageErrorMessage } from "./branding-image";
import { type MediaUploadAuthorization, uploadAuthorizedMedia } from "./media-upload";

export type MediaUploadPurpose =
  | "school_branding"
  | "website_page"
  | "blog_artwork"
  | "product_artwork"
  | "product_content"
  | "lesson_media"
  | "lesson_content"
  | "downloadable_file"
  | "community_artwork"
  | "community_content"
  | "learner_avatar"
  | "certificate_template"
  | "email_content";

export type MediaAccessPolicy = "public" | "private";
export type MediaCategory = "library" | "user_uploads";

export type CourseLitMediaRecord = {
  id: string;
  schoolId: string;
  canonicalUrl: string;
  thumbnailUrl: string | null;
  fileName: string;
  mimeType: string;
  byteSize: number;
  width: number | null;
  height: number | null;
  kind: "image" | "video" | "audio" | "document" | "other";
  category: MediaCategory;
  altText: string;
  caption: string;
  accessPolicy: MediaAccessPolicy;
  status: "active" | "deleting";
  usageCount: number;
  createdAt: string;
  updatedAt: string;
};

export type CourseLitMedia = CourseLitMediaRecord &
  LibraryMedia & {
    url: string;
    thumbnailUrl: string | null;
    alt: string | null;
    fileName: string;
    mimeType: string;
    byteSize: number;
    title: string | null;
  };

export type CourseLitMediaUploaderOptions = {
  schoolId: string;
  purpose: MediaUploadPurpose;
  accessPolicy: MediaAccessPolicy;
};

export type CourseLitMediaUploadCallbacks = {
  onProgress?: (progress: number) => void;
};

function mediaFromApi(item: CourseLitMediaRecord): CourseLitMedia {
  return {
    ...item,
    url: item.canonicalUrl,
    alt: item.altText || null,
    title: item.caption || null,
  };
}

export function mediaMatchesAcceptedTypes(
  media: Pick<CourseLitMedia, "fileName" | "mimeType">,
  acceptedTypes?: string[],
): boolean {
  return matchesMime(media.mimeType ?? "", media.fileName ?? undefined, acceptedTypes);
}

export function filterCourseLitMediaAdapters(
  adapters: MediaUploaderAdapters<CourseLitMedia>,
  acceptedTypes?: string[],
): MediaUploaderAdapters<CourseLitMedia> {
  if (!acceptedTypes?.length || !adapters.listMedia) return adapters;
  const listMedia = adapters.listMedia;
  return {
    ...adapters,
    listMedia: async (query) => {
      const items = await listMedia(query);
      return items.filter((item) => mediaMatchesAcceptedTypes(item, acceptedTypes));
    },
  };
}

async function throwResponseError(response: Response, fallback: string): Promise<void> {
  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as {
    message?: unknown;
    details?: { reason?: unknown; limit?: unknown; allowed?: unknown };
  } | null;
  throw new Error(uploadErrorMessage(body, fallback));
}

/**
 * The message for a refused upload; a full plan points at the plan page, and
 * a school without a plan is told it needs one.
 */
export function uploadErrorMessage(
  body: {
    message?: unknown;
    details?: { reason?: unknown; limit?: unknown; allowed?: unknown };
  } | null,
  fallback: string,
): string {
  const reason = body?.details?.reason;
  if (reason === "plan_limit_reached" && body?.details?.limit === "max_upload_bytes") {
    const allowed = body.details.allowed;
    // A school without a plan or trial allows no uploads at all (#1160):
    // "0 bytes per file" would read like a real plan limit.
    if (allowed === 0) {
      return "Your school needs a plan before you can upload files. Pick a plan to go live, then try again.";
    }
    return typeof allowed === "number"
      ? `This file is larger than your plan allows (${formatBytes(allowed)} per file). Move to a bigger plan to upload larger files.`
      : "This file is larger than your plan allows. Move to a bigger plan to upload larger files.";
  }
  if (reason === "plan_limit_reached") {
    return "Your school is out of storage. Delete files you don't need, or move to a bigger plan.";
  }
  if (reason === "uploads_unavailable") {
    return "File uploads are unavailable right now. Please try again shortly.";
  }
  if (reason === "billing_unavailable") {
    return "Uploads are paused for a moment. Try again shortly.";
  }
  if (reason === "unsupported_media_type" || reason === "unsupported_avatar_type") {
    return "This type of file can't be used here. For an image, choose a PNG, JPEG, WebP, GIF or AVIF file.";
  }
  if (reason === "media_content_mismatch") {
    return "This file isn't what its name says it is. Open it, save it again as the right type, then upload it.";
  }
  const brandingMessage = brandingImageErrorMessage(reason);
  if (brandingMessage) return brandingMessage;
  return typeof body?.message === "string" && body.message.trim()
    ? body.message
    : fallback;
}

function requestHeaders(schoolId: string) {
  return {
    "content-type": "application/json",
    "x-school-id": schoolId,
  };
}

export async function uploadCourseLitMedia(
  options: CourseLitMediaUploaderOptions,
  file: File,
  meta: MediaUploadMeta,
  callbacks: CourseLitMediaUploadCallbacks = {},
): Promise<CourseLitMedia> {
  if (file.size === 0) {
    throw new Error("This file is empty. Choose a file that has something in it.");
  }
  const headers = requestHeaders(options.schoolId);
  const authorizationResponse = await fetch("/api/v1/media/upload-authorizations", {
    method: "POST",
    credentials: "include",
    headers,
    body: JSON.stringify({
      fileName: meta.fileName || file.name,
      mimeType: meta.mimeType || file.type || "application/octet-stream",
      byteSize: file.size,
      purpose: options.purpose,
      accessPolicy: options.accessPolicy,
    }),
  });
  await throwResponseError(authorizationResponse, "Unable to authorize this upload.");
  const authorization =
    (await authorizationResponse.json()) as MediaUploadAuthorization;
  const uploadId = await uploadAuthorizedMedia(file, authorization, {
    accessPolicy: options.accessPolicy,
    onProgress: callbacks.onProgress,
  });

  const finalizedResponse = await fetch("/api/v1/media", {
    method: "POST",
    credentials: "include",
    headers,
    body: JSON.stringify({
      uploadId,
      authorizationToken: authorization.authorizationToken,
      altText: (meta.alt ?? "").slice(0, 1000),
      caption: (meta.title ?? "").slice(0, 2000),
    }),
  });
  await throwResponseError(finalizedResponse, "Unable to register the uploaded media.");
  return mediaFromApi((await finalizedResponse.json()) as CourseLitMediaRecord);
}

export async function listCourseLitMedia(
  schoolId: string,
  query = "",
  category: MediaCategory = "library",
  accessPolicy?: MediaAccessPolicy,
): Promise<CourseLitMedia[]> {
  const params = new URLSearchParams({ limit: "50" });
  if (query.trim()) params.set("search", query.trim());
  params.set("category", category);
  if (accessPolicy) params.set("accessPolicy", accessPolicy);
  const response = await fetch(`/api/v1/media?${params.toString()}`, {
    credentials: "include",
    cache: "no-store",
    headers: { "x-school-id": schoolId },
  });
  await throwResponseError(response, "Unable to load the media library.");
  const body = (await response.json()) as { items?: CourseLitMediaRecord[] };
  return (body.items ?? []).map(mediaFromApi);
}

export async function getCourseLitMedia(
  schoolId: string,
  mediaId: string,
): Promise<CourseLitMedia | null> {
  const response = await fetch(`/api/v1/media/${encodeURIComponent(mediaId)}`, {
    credentials: "include",
    cache: "no-store",
    headers: { "x-school-id": schoolId },
  });
  if (response.status === 404) return null;
  await throwResponseError(response, "Unable to load the media item.");
  return mediaFromApi((await response.json()) as CourseLitMediaRecord);
}

export async function searchCourseLitUnsplash(
  schoolId: string,
  query?: string,
): Promise<UnsplashSearchResult> {
  const params = new URLSearchParams();
  if (query?.trim()) params.set("q", query.trim());
  const suffix = params.toString() ? `?${params.toString()}` : "";
  const response = await fetch(`/api/v1/media/unsplash${suffix}`, {
    credentials: "include",
    cache: "no-store",
    headers: { "x-school-id": schoolId },
  });
  await throwResponseError(response, "Unable to search Unsplash.");
  return (await response.json()) as UnsplashSearchResult;
}

export function useCourseLitMediaUploader(
  options: CourseLitMediaUploaderOptions,
): MediaUploaderAdapters<CourseLitMedia> {
  const { accessPolicy, purpose, schoolId } = options;
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const uploadMedia = useCallback(
    async (file: File, meta: MediaUploadMeta) => {
      setIsUploading(true);
      setUploadProgress(0);
      try {
        return await uploadCourseLitMedia(
          { schoolId, purpose, accessPolicy },
          file,
          meta,
          {
            onProgress: setUploadProgress,
          },
        );
      } finally {
        setIsUploading(false);
      }
    },
    [accessPolicy, purpose, schoolId],
  );
  // A picker for a public place offers only public files: a private file is
  // served by an expiring signed URL, which breaks once it is shown there.
  const listMedia = useCallback(
    (query: string) =>
      listCourseLitMedia(
        schoolId,
        query,
        "library",
        accessPolicy === "public" ? "public" : undefined,
      ),
    [accessPolicy, schoolId],
  );
  const searchUnsplash = useCallback(
    (query?: string) => searchCourseLitUnsplash(schoolId, query),
    [schoolId],
  );

  return useMemo(
    () => ({ uploadMedia, listMedia, searchUnsplash, isUploading, uploadProgress }),
    [isUploading, listMedia, searchUnsplash, uploadMedia, uploadProgress],
  );
}
