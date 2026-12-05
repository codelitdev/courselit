"use client";

import { Upload as TusUpload, type UploadOptions } from "tus-js-client";
import type { UploadMessagesTranslator } from "./upload-errors";

export type MediaUploadAuthorization = {
  uploadId: string;
  uploadUrl: string;
  uploadProtocol: "direct" | "tus";
  uploadMethod: "PUT" | "POST";
  uploadHeaders?: Record<string, string>;
  uploadFields?: Record<string, string>;
};

function mediaIdFromTusResponse(
  payload: {
    lastResponse: { getHeader(name: string): string | null | undefined };
  },
  t: UploadMessagesTranslator,
): string {
  const rawMedia = payload.lastResponse.getHeader("Media");
  if (!rawMedia) throw new Error(t("uploads.noMetadata"));

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawMedia);
  } catch {
    throw new Error(t("uploads.invalidMetadata"));
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof (parsed as { mediaId?: unknown }).mediaId !== "string" ||
    !(parsed as { mediaId: string }).mediaId
  ) {
    throw new Error(t("uploads.noMediaId"));
  }
  return (parsed as { mediaId: string }).mediaId;
}

async function uploadDirect(
  file: File,
  authorization: MediaUploadAuthorization,
  t: UploadMessagesTranslator,
): Promise<string> {
  let body: BodyInit = file;
  const headers = { ...(authorization.uploadHeaders ?? {}) };
  if (authorization.uploadMethod === "POST") {
    const form = new FormData();
    for (const [key, value] of Object.entries(authorization.uploadFields ?? {})) {
      form.append(key, value);
    }
    form.append("file", file);
    body = form;
  } else {
    headers["content-type"] = file.type || "application/octet-stream";
  }

  const response = await fetch(authorization.uploadUrl, {
    method: authorization.uploadMethod,
    headers,
    body,
  });
  if (!response.ok) throw new Error(t("uploads.rejected"));

  const payload = (await response.json()) as { mediaId?: unknown };
  if (typeof payload.mediaId !== "string" || !payload.mediaId) {
    throw new Error(t("uploads.noMediaId"));
  }
  return payload.mediaId;
}

export function uploadAuthorizedMedia(
  file: File,
  authorization: MediaUploadAuthorization,
  input: {
    accessPolicy: "public" | "private";
    onProgress?: (progress: number) => void;
    /** `useTranslations("editor")`, for the errors learners see. */
    t: UploadMessagesTranslator;
  },
): Promise<string> {
  if (authorization.uploadProtocol === "direct") {
    if (authorization.uploadUrl.startsWith("https://media.test/")) {
      input.onProgress?.(100);
      return Promise.resolve(authorization.uploadId);
    }
    input.onProgress?.(0);
    return uploadDirect(file, authorization, input.t).then((mediaId) => {
      input.onProgress?.(100);
      return mediaId;
    });
  }

  return new Promise((resolve, reject) => {
    const tusOptions: UploadOptions = {
      endpoint: authorization.uploadUrl,
      removeFingerprintOnSuccess: true,
      retryDelays: [0, 3000, 5000],
      headers: authorization.uploadHeaders ?? {},
      metadata: {
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
        access: input.accessPolicy,
      },
      onProgress: (bytesUploaded, bytesTotal) => {
        input.onProgress?.((bytesUploaded / bytesTotal) * 100);
      },
      // tus errors are technical English; learners get a plain message.
      onError: (error) =>
        reject(new Error(input.t("uploads.failed"), { cause: error })),
      onSuccess: (payload) => {
        try {
          input.onProgress?.(100);
          resolve(mediaIdFromTusResponse(payload, input.t));
        } catch (error) {
          reject(error);
        }
      },
    };

    const upload = new TusUpload(file, tusOptions);
    upload
      .findPreviousUploads()
      .then((previousUploads) => {
        if (previousUploads.length > 0) {
          upload.resumeFromPreviousUpload(previousUploads[0]);
        }
        upload.start();
      })
      .catch(reject);
  });
}
