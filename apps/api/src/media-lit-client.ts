import { randomBytes } from "node:crypto";
import { MediaLit, MediaLitRequestError as SdkRequestError } from "medialit";
import type {
  MediaAccessPolicy,
  MediaLitAsset,
  MediaLitClient,
  MediaLitDerivative,
  MediaLitDerivatives,
  MediaLitProcessing,
  MediaResourceType,
} from "./media.js";

type MediaLitResponse = {
  mediaId?: unknown;
  originalFileName?: unknown;
  fileName?: unknown;
  mimeType?: unknown;
  size?: unknown;
  access?: unknown;
  group?: unknown;
  file?: unknown;
  thumbnail?: unknown;
  derivatives?: unknown;
};

const DERIVATIVE_STATUSES = ["queued", "processing", "ready", "failed"] as const;
const PLAYER_DERIVATIVES = ["hls", "mp4", "captions"] as const;

const UPLOAD_HEAD_TIMEOUT_MS = 15_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function httpUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** One derivative, or undefined when it is missing or malformed. A `ready`
 * derivative without a usable URL is treated as missing. */
function derivativeFromResponse(value: unknown): MediaLitDerivative | undefined {
  if (!isRecord(value)) return undefined;
  const status = DERIVATIVE_STATUSES.find((candidate) => candidate === value.status);
  if (!status) return undefined;
  const url = httpUrl(value.url);
  if (status === "ready" && !url) return undefined;
  return {
    status,
    ...(url ? { url } : {}),
    ...(typeof value.language === "string" && value.language
      ? { language: value.language }
      : {}),
  };
}

/** The derivatives players use, or undefined when MediaLit reports none
 * (images, older servers, processing off). */
function derivativesFromResponse(value: unknown): MediaLitDerivatives | undefined {
  if (!isRecord(value)) return undefined;
  const derivatives: MediaLitDerivatives = {};
  for (const name of PLAYER_DERIVATIVES) {
    const derivative = derivativeFromResponse(value[name]);
    if (derivative) derivatives[name] = derivative;
  }
  return Object.keys(derivatives).length > 0 ? derivatives : undefined;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`medialit_invalid_${field}`);
  }
  return value;
}

function requiredNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`medialit_invalid_${field}`);
  }
  return value;
}

function assetFromResponse(value: unknown): MediaLitAsset {
  const response = value as MediaLitResponse;
  const derivatives = derivativesFromResponse(response.derivatives);
  return {
    mediaLitId: requiredString(response.mediaId, "media_id"),
    // Callers check it: uploads need the school's group, moved files may have none.
    group:
      typeof response.group === "string" && response.group.length > 0
        ? response.group
        : null,
    canonicalUrl: requiredString(response.file, "file_url"),
    thumbnailUrl:
      typeof response.thumbnail === "string" && response.thumbnail.length > 0
        ? response.thumbnail
        : null,
    fileName: requiredString(
      response.originalFileName ?? response.fileName,
      "file_name",
    ),
    mimeType: requiredString(response.mimeType, "mime_type"),
    byteSize: requiredNumber(response.size, "size"),
    width: null,
    height: null,
    accessPolicy:
      response.access === "public" || response.access === "private"
        ? response.access
        : null,
    ...(derivatives ? { derivatives } : {}),
  };
}

function endpointFromEnv(value: string | undefined): string {
  const endpoint = value?.trim();
  if (!endpoint) throw new Error("MEDIALIT_SERVER_AND_APIKEY_REQUIRED");
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("MEDIALIT_SERVER_INVALID");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("MEDIALIT_SERVER_INVALID");
  }
  return url.toString().replace(/\/$/, "");
}

/** A request MediaLit answered with an error status (`medialit_request_failed_<status>`). */
export class MediaLitRequestError extends Error {
  constructor(
    readonly status: number,
    /** From `Retry-After`, when MediaLit sent one (it does with 429). */
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(`medialit_request_failed_${status}`);
  }
}

/** The SDK's message for an ID that isn't a MediaLit ID; it refuses one
 * before making a request. */
const SDK_INVALID_MEDIA_ID = "Invalid media ID";

/**
 * Runs one SDK call and gives its failures the errors CourseLit expects: a
 * `MediaLitRequestError` for an error response (callers read its status and
 * Retry-After), and `medialit_invalid_response` for a body that isn't JSON.
 * An ID the SDK refuses can't name a MediaLit file, so it is a 404.
 */
async function call<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof SdkRequestError) {
      throw new MediaLitRequestError(error.status, error.retryAfterSeconds);
    }
    if (error instanceof Error && error.message === SDK_INVALID_MEDIA_ID) {
      throw new MediaLitRequestError(404);
    }
    if (error instanceof SyntaxError) throw new Error("medialit_invalid_response");
    throw error;
  }
}

export class HttpMediaLitClient implements MediaLitClient {
  private readonly endpoint: string;
  private readonly sdk: MediaLit;

  constructor(input: { endpoint: string; apiKey: string }) {
    this.endpoint = endpointFromEnv(input.endpoint);
    const apiKey = input.apiKey.trim();
    if (!apiKey) throw new Error("MEDIALIT_SERVER_AND_APIKEY_REQUIRED");
    this.sdk = new MediaLit({ apiKey, endpoint: this.endpoint });
  }

  async authorizeUpload(input: {
    schoolId: string;
    fileName: string;
    mimeType: string;
    byteSize: number;
    purpose: MediaResourceType;
    accessPolicy: MediaAccessPolicy;
    expiresAt: Date;
  }) {
    void input.fileName;
    void input.mimeType;
    void input.byteSize;
    void input.purpose;
    const signature = requiredString(
      await call(() => this.sdk.getSignature({ group: input.schoolId })),
      "signature",
    );
    return {
      // MediaLit allocates its asset ID after the browser upload. The returned
      // ID is retained for the local provider; real clients finalize with the
      // mediaId returned by MediaLit's upload response.
      uploadId: `media_authorization_${randomBytes(12).toString("base64url")}`,
      uploadUrl: `${this.endpoint}/media/create/resumable`,
      uploadProtocol: "tus" as const,
      uploadMethod: "POST" as const,
      uploadHeaders: { "x-medialit-signature": signature },
      uploadFields: { access: input.accessPolicy, group: input.schoolId },
      expiresAt: input.expiresAt,
    };
  }

  async inspectUpload(input: { schoolId: string; uploadId: string }) {
    // The upload id is MediaLit's media id; `get` also returns unsealed media.
    return this.getAsset({ schoolId: input.schoolId, mediaLitId: input.uploadId });
  }

  async readUploadHead(input: { upload: MediaLitAsset; maxBytes: number }) {
    const response = await fetch(input.upload.canonicalUrl, {
      headers: { range: `bytes=0-${input.maxBytes - 1}` },
      signal: AbortSignal.timeout(UPLOAD_HEAD_TIMEOUT_MS),
    });
    if (!response.ok || !response.body) throw new Error("medialit_upload_read_failed");
    // A server that ignores the range sends the whole file: stop reading then.
    const head = Buffer.alloc(input.maxBytes);
    let length = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      length += Buffer.from(chunk).copy(head, length);
      if (length >= input.maxBytes) break;
    }
    return head.subarray(0, length);
  }

  async discardUpload(input: { schoolId: string; uploadId: string }) {
    await this.deleteAsset({ schoolId: input.schoolId, mediaLitId: input.uploadId });
  }

  async finalizeUpload(input: {
    schoolId: string;
    uploadId: string;
    processing: MediaLitProcessing;
  }) {
    void input.schoolId;
    return assetFromResponse(
      await call(() => this.sdk.seal(input.uploadId, { processing: input.processing })),
    );
  }

  async getAsset(input: { schoolId: string; mediaLitId: string }) {
    void input.schoolId;
    return assetFromResponse(await call(() => this.sdk.get(input.mediaLitId)));
  }

  async deleteAsset(input: { schoolId: string; mediaLitId: string }) {
    void input.schoolId;
    await call(() => this.sdk.delete(input.mediaLitId));
  }

  /** One page of the ids in exactly this group; empty after the last one. */
  async listGroupPage(group: string, page: number): Promise<{ ids: string[]; last: boolean }> {
    const files = await call(() => this.sdk.list(page, PURGE_PAGE_SIZE, { group }));
    return {
      // The server matches groups by prefix.
      ids: files.filter((file) => file.group === group).map((file) => file.mediaId),
      last: files.length === 0,
    };
  }

  /** One page of the trash, which every school shares. */
  async listTrashPage(page: number): Promise<{ items: TrashedFile[]; last: boolean }> {
    const { items } = await call(() => this.sdk.listTrash(page, PURGE_PAGE_SIZE));
    return {
      items: items.map((item) => ({ mediaLitId: item.mediaId, group: item.group ?? null })),
      last: items.length === 0,
    };
  }

  /** Deletes a trashed file for good. `deleteAsset` only moves it to the trash. */
  async deleteFromTrash(mediaLitId: string): Promise<void> {
    await call(() => this.sdk.deleteFromTrash(mediaLitId));
  }
}

const PURGE_PAGE_SIZE = 100;

export type TrashedFile = { mediaLitId: string; group: string | null };

/** What deleting a whole school's files needs (school-cleanup.ts). */
export type MediaPurgeClient = Pick<
  HttpMediaLitClient,
  "getAsset" | "deleteAsset" | "listGroupPage" | "listTrashPage" | "deleteFromTrash"
>;

export function createMediaLitClientFromEnv(
  env: Record<string, string | undefined> = process.env,
): HttpMediaLitClient {
  const apiKey = env.MEDIALIT_APIKEY?.trim();
  if (!apiKey) throw new Error("MEDIALIT_SERVER_AND_APIKEY_REQUIRED");
  return new HttpMediaLitClient({
    endpoint: env.MEDIALIT_SERVER ?? "",
    apiKey,
  });
}
