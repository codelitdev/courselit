import { createHash, randomBytes } from "node:crypto";
import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  type PlatformRequestContext,
  serializeDate,
  uuidv7,
} from "@codelitdev/platform";
import type { MediaRef } from "@courselit/api-contract";
import {
  and,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  lt,
  notExists,
  or,
} from "drizzle-orm";
import {
  communityImageUrls,
  isWellFormedCommunityContent,
} from "@courselit/api-contract/community-content";
import * as schema from "./db/schema/index.js";
import { isUniqueViolation } from "./db/unique-violation.js";
import { mediaLinkIn } from "./media-links.js";
import {
  contentMatchesType,
  MEDIA_HEAD_BYTES,
  maxBytesForPurpose,
  mayBePublic,
  mediaTypeAllowed,
  needsContentCheck,
} from "./media-types.js";
import {
  type MediaUploadGrant,
  signMediaUploadToken,
  verifyMediaUploadToken,
} from "./media-upload-token.js";
import type { CourseLitPermission } from "./permissions.js";
import type { AppDb } from "./types.js";
import type { StorageGate, Uploader } from "./storage.js";

export const MEDIA_RESOURCE_TYPES = [
  "school_branding",
  "website_page",
  "blog_artwork",
  "product_artwork",
  "product_content",
  "lesson_media",
  "lesson_content",
  "downloadable_file",
  "community_artwork",
  "community_content",
  "learner_avatar",
  "certificate_template",
  "email_content",
] as const;

export type MediaResourceType = (typeof MEDIA_RESOURCE_TYPES)[number];
export type MediaKind = "image" | "video" | "audio" | "document" | "other";
export type MediaAccessPolicy = "public" | "private";
export type MediaCategory = "library" | "user_uploads";

/** Convert a catalog row into the platform's shared media reference. */
export function mediaRefFromCatalog(
  row: Pick<
    typeof schema.media.$inferSelect,
    | "publicId"
    | "canonicalUrl"
    | "thumbnailUrl"
    | "altText"
    | "fileName"
    | "mimeType"
    | "byteSize"
    | "caption"
    | "kind"
  >,
): MediaRef {
  return {
    mediaId: row.publicId,
    url: row.canonicalUrl,
    ...(row.thumbnailUrl ? { thumbnailUrl: row.thumbnailUrl } : {}),
    ...(row.altText ? { alt: row.altText } : {}),
    ...(row.fileName ? { fileName: row.fileName } : {}),
    ...(row.mimeType ? { mimeType: row.mimeType } : {}),
    ...(row.byteSize !== null ? { byteSize: row.byteSize } : {}),
    ...(row.caption ? { title: row.caption } : {}),
    kind: row.kind,
  };
}

export function normalizeMediaRef(input: unknown): MediaRef | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  const url = typeof value.url === "string" ? value.url.trim() : "";
  if (!url) return null;
  const mediaId = typeof value.mediaId === "string" ? value.mediaId.trim() : "";
  const thumbnailUrl =
    typeof value.thumbnailUrl === "string" ? value.thumbnailUrl.trim() : "";
  const alt = typeof value.alt === "string" ? value.alt.trim() : "";
  const fileName = typeof value.fileName === "string" ? value.fileName.trim() : "";
  const mimeType = typeof value.mimeType === "string" ? value.mimeType.trim() : "";
  const byteSize = typeof value.byteSize === "number" ? value.byteSize : undefined;
  const title = typeof value.title === "string" ? value.title.trim() : "";
  const kind =
    value.kind === "image" ||
    value.kind === "video" ||
    value.kind === "audio" ||
    value.kind === "document" ||
    value.kind === "other"
      ? value.kind
      : undefined;
  return {
    ...(mediaId ? { mediaId } : {}),
    url,
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(alt ? { alt } : {}),
    ...(fileName ? { fileName } : {}),
    ...(mimeType ? { mimeType } : {}),
    ...(byteSize !== undefined ? { byteSize } : {}),
    ...(title ? { title } : {}),
    ...(kind ? { kind } : {}),
  };
}

/** A version of a file that MediaLit makes after the seal. */
export type MediaLitDerivative = {
  status: "queued" | "processing" | "ready" | "failed";
  /** Set once it is `ready`; signed and expiring for private files. */
  url?: string;
  /** Captions only: the spoken language, as an ISO 639-1 code. */
  language?: string;
};

/** The versions players use: HLS, the web MP4 and WebVTT captions. */
export type MediaLitDerivatives = {
  hls?: MediaLitDerivative;
  mp4?: MediaLitDerivative;
  captions?: MediaLitDerivative;
};

export type MediaLitAsset = {
  mediaLitId: string;
  /** Null when MediaLit has none: some files from older CourseLit schools. */
  group: string | null;
  canonicalUrl: string;
  thumbnailUrl: string | null;
  fileName: string;
  mimeType: string;
  byteSize: number;
  width: number | null;
  height: number | null;
  /** Who MediaLit serves the file to; null when it doesn't say. */
  accessPolicy?: MediaAccessPolicy | null;
  /** What MediaLit made of a video or audio file so far, when it reports it. */
  derivatives?: MediaLitDerivatives;
};

/**
 * Whether MediaLit's answer is about the file this media entry records. An
 * entry moved from a v0 school records its v0 group, and some of those files
 * have no group in MediaLit; the school's own uploads always have one.
 */
export function isAssetOfMedia(
  asset: Pick<MediaLitAsset, "group">,
  media: { mediaLitGroup: string | null },
  schoolId: string,
): boolean {
  if (asset.group === null) return media.mediaLitGroup !== null;
  return asset.group === (media.mediaLitGroup ?? schoolId);
}

/** What MediaLit makes from a sealed video or audio file, set per seal. */
export type MediaLitProcessing = {
  videoStreaming: "hls" | "mp4" | "off";
  generateCaptions: boolean;
};

/**
 * School content, which staff upload, streams with HLS and gets captions.
 * Every school shares one MediaLit app, so CourseLit decides on each seal
 * rather than leaving it to the app's settings.
 */
export const STAFF_MEDIA_PROCESSING: MediaLitProcessing = {
  videoStreaming: "hls",
  generateCaptions: true,
};

/**
 * Learners' own uploads (avatars, community posts) are played as uploaded,
 * so they use no processing minutes.
 */
export const LEARNER_MEDIA_PROCESSING: MediaLitProcessing = {
  videoStreaming: "off",
  generateCaptions: false,
};

export type MediaLitClient = {
  authorizeUpload(input: {
    schoolId: string;
    fileName: string;
    mimeType: string;
    byteSize: number;
    purpose: MediaResourceType;
    accessPolicy: MediaAccessPolicy;
    expiresAt: Date;
  }): Promise<{
    uploadId: string;
    uploadUrl: string;
    uploadProtocol: "direct" | "tus";
    uploadMethod: "PUT" | "POST";
    uploadHeaders: Record<string, string>;
    uploadFields: Record<string, string>;
    expiresAt: Date;
  }>;
  /**
   * Reads an upload before it is sealed, so CourseLit can check its group,
   * size and type first (S1). MediaLit's seal and delete aren't scoped to a
   * group, so nothing may be sealed or deleted before the group is checked.
   */
  inspectUpload(input: { schoolId: string; uploadId: string }): Promise<MediaLitAsset>;
  /**
   * The first bytes of an inspected upload. MediaLit repeats the type the
   * browser declared, so CourseLit checks the bytes itself.
   */
  readUploadHead(input: { upload: MediaLitAsset; maxBytes: number }): Promise<Uint8Array>;
  /** Deletes an upload that won't be kept. Only after `inspectUpload` matched the group. */
  discardUpload(input: { schoolId: string; uploadId: string }): Promise<void>;
  finalizeUpload(input: {
    schoolId: string;
    uploadId: string;
    processing: MediaLitProcessing;
  }): Promise<MediaLitAsset>;
  getAsset(input: { schoolId: string; mediaLitId: string }): Promise<MediaLitAsset>;
  deleteAsset(input: { schoolId: string; mediaLitId: string }): Promise<void>;
};

/** How each kind of file starts, for the local provider. */
const SAMPLE_HEADS: readonly (readonly [string, Uint8Array])[] = (
  [
    ["image/png", "\x89PNG\r\n\x1a\n"],
    ["image/jp", "\xff\xd8\xff\xe0"],
    ["image/gif", "GIF89a"],
    ["image/webp", "RIFF\0\0\0\0WEBP"],
    ["image/avif", "\0\0\0\x1cftypavif"],
    ["image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
    ["application/pdf", "%PDF-1.7"],
    ["video/", "\0\0\0\x20ftypisom"],
    ["audio/", "ID3"],
  ] as const
).map(([type, head]) => [type, Buffer.from(head, "latin1")] as const);

/**
 * Local/test provider. The production API injects the MediaLit adapter at its
 * composition boundary; this provider keeps the generated reference app
 * deployable without requiring a MediaLit service during development.
 */
export class MemoryMediaLitClient implements MediaLitClient {
  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly options: {
      /**
       * Models MediaLit's seal-time conversion (v0.8.0 converts images to
       * WebP when sealing): returns what the sealed asset becomes, or null
       * to keep the original. By default nothing is converted.
       */
      convertOnSeal?: (original: {
        fileName: string;
        mimeType: string;
        byteSize: number;
      }) => { fileName: string; mimeType: string; byteSize: number } | null;
    } = {},
  ) {}

  private readonly uploads = new Map<
    string,
    {
      schoolId: string;
      fileName: string;
      mimeType: string;
      byteSize: number;
      accessPolicy: MediaAccessPolicy;
      expiresAt: Date;
    }
  >();
  private readonly uploadBytes = new Map<string, Uint8Array>();
  private readonly assets = new Map<string, MediaLitAsset>();
  private readonly processing = new Map<string, MediaLitProcessing>();

  async authorizeUpload(input: {
    schoolId: string;
    fileName: string;
    mimeType: string;
    byteSize: number;
    purpose: MediaResourceType;
    accessPolicy: MediaAccessPolicy;
    expiresAt: Date;
  }) {
    const uploadId = `upload_${randomBytes(18).toString("base64url")}`;
    this.uploads.set(uploadId, input);
    return {
      uploadId,
      uploadUrl: `https://media.test/uploads/${uploadId}`,
      uploadProtocol: "direct" as const,
      uploadMethod: "PUT" as const,
      uploadHeaders: {},
      uploadFields: {},
      expiresAt: input.expiresAt,
    };
  }

  async inspectUpload(input: { schoolId: string; uploadId: string }): Promise<MediaLitAsset> {
    const upload = this.uploads.get(input.uploadId);
    if (!upload || upload.expiresAt <= this.now()) {
      throw new Error("media_upload_invalid_or_expired");
    }
    return {
      mediaLitId: input.uploadId,
      group: upload.schoolId,
      canonicalUrl: `https://media.test/uploads/${input.uploadId}`,
      thumbnailUrl: null,
      fileName: upload.fileName,
      mimeType: upload.mimeType,
      byteSize: upload.byteSize,
      width: null,
      height: null,
      accessPolicy: upload.accessPolicy,
    };
  }

  /** Nothing is really uploaded here, so by default an upload has the bytes
   * its type promises. */
  async readUploadHead(input: { upload: MediaLitAsset; maxBytes: number }) {
    const bytes =
      this.uploadBytes.get(input.upload.mediaLitId) ??
      SAMPLE_HEADS.find(([type]) => input.upload.mimeType.startsWith(type))?.[1] ??
      new Uint8Array();
    return bytes.subarray(0, input.maxBytes);
  }

  /** Sets what an upload really contains, for tests. */
  setUploadBytes(uploadId: string, bytes: Uint8Array): void {
    this.uploadBytes.set(uploadId, bytes);
  }

  /** Models a browser that sends the media service something other than what
   * was authorized, for tests. */
  changeUpload(
    uploadId: string,
    change: { mimeType?: string; byteSize?: number; accessPolicy?: MediaAccessPolicy },
  ): void {
    const upload = this.uploads.get(uploadId);
    if (!upload) throw new Error("media_upload_invalid_or_expired");
    this.uploads.set(uploadId, { ...upload, ...change });
  }

  async discardUpload(input: { schoolId: string; uploadId: string }) {
    void input.schoolId;
    this.uploads.delete(input.uploadId);
  }

  async finalizeUpload(input: {
    schoolId: string;
    uploadId: string;
    processing: MediaLitProcessing;
  }) {
    const upload = this.uploads.get(input.uploadId);
    if (
      !upload ||
      upload.schoolId !== input.schoolId ||
      upload.expiresAt <= this.now()
    ) {
      throw new Error("media_upload_invalid_or_expired");
    }
    this.uploads.delete(input.uploadId);
    const mediaLitId = `asset_${randomBytes(18).toString("base64url")}`;
    const converted = this.options.convertOnSeal?.(upload) ?? null;
    const sealed = converted ?? upload;
    const asset = {
      mediaLitId,
      group: upload.schoolId,
      canonicalUrl: converted
        ? `https://media.test/assets/${mediaLitId}/${converted.fileName}`
        : `https://media.test/assets/${mediaLitId}`,
      thumbnailUrl: upload.mimeType.startsWith("image/")
        ? `https://media.test/assets/${mediaLitId}/thumbnail`
        : null,
      fileName: sealed.fileName,
      mimeType: sealed.mimeType,
      byteSize: sealed.byteSize,
      width: null,
      height: null,
      accessPolicy: upload.accessPolicy,
    };
    this.assets.set(mediaLitId, asset);
    this.processing.set(mediaLitId, input.processing);
    return asset;
  }

  async getAsset(input: { schoolId: string; mediaLitId: string }) {
    const asset = this.assets.get(input.mediaLitId);
    if (!asset || asset.group !== input.schoolId) {
      throw new Error("media_asset_not_found");
    }
    return asset;
  }

  async deleteAsset(input: { schoolId: string; mediaLitId: string }) {
    void input.schoolId;
    this.assets.delete(input.mediaLitId);
  }

  /** The processing an asset was sealed with, for tests. */
  processingFor(mediaLitId: string): MediaLitProcessing | undefined {
    return this.processing.get(mediaLitId);
  }

  /** Models MediaLit finishing (or failing) derivatives, for tests. */
  setDerivatives(mediaLitId: string, derivatives: MediaLitDerivatives): void {
    const asset = this.assets.get(mediaLitId);
    if (!asset) throw new Error("media_asset_not_found");
    this.assets.set(mediaLitId, { ...asset, derivatives });
  }

  /** How many sealed assets it holds, for tests. */
  assetCount(): number {
    return this.assets.size;
  }
}

type Ctx = PlatformRequestContext<string, string, CourseLitPermission>;

export type MediaDto = {
  id: string;
  schoolId: string;
  canonicalUrl: string;
  thumbnailUrl: string | null;
  fileName: string;
  mimeType: string;
  byteSize: number;
  width: number | null;
  height: number | null;
  kind: MediaKind;
  category: MediaCategory;
  altText: string;
  caption: string;
  accessPolicy: MediaAccessPolicy;
  status: "active" | "deleting";
  usageCount: number;
  createdAt: string;
  updatedAt: string;
};

export type MediaReferenceDto = {
  resourceType: MediaResourceType;
  resourceId: string;
  parentResourceId: string | null;
};

export type UploadAuthorizationDto = {
  uploadId: string;
  uploadUrl: string;
  uploadProtocol: "direct" | "tus";
  uploadMethod: "PUT" | "POST";
  uploadHeaders: Record<string, string>;
  uploadFields: Record<string, string>;
  expiresAt: string;
};

/** Staff also get what the upload was authorized for, signed, to save it with. */
export type StaffUploadAuthorizationDto = UploadAuthorizationDto & {
  authorizationToken: string;
};

export type LearnerMediaViewer = {
  schoolId: string;
  schoolAccountId?: string;
  learnerId: string;
  learnerPublicId: string;
};

export function kindForMime(mimeType: string): MediaKind {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  if (
    mimeType === "application/pdf" ||
    mimeType.startsWith("text/") ||
    mimeType.includes("document")
  ) {
    return "document";
  }
  return "other";
}

function toDto(
  row: typeof schema.media.$inferSelect,
  publicSchoolId: string,
  usageCount: number,
): MediaDto {
  return {
    id: row.publicId,
    schoolId: publicSchoolId,
    canonicalUrl: row.canonicalUrl,
    thumbnailUrl: row.thumbnailUrl,
    fileName: row.fileName,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    width: row.width,
    height: row.height,
    kind: row.kind,
    category: row.category,
    altText: row.altText,
    caption: row.caption,
    accessPolicy: row.accessPolicy,
    status: row.status,
    usageCount,
    createdAt: serializeDate(row.createdAt),
    updatedAt: serializeDate(row.updatedAt),
  };
}

function has(ctx: Ctx, permission: CourseLitPermission) {
  return Boolean(ctx.tenantId && ctx.permissions.has(permission));
}

function invalid(reason: string): { ok: false; error: PlatformError } {
  return {
    ok: false,
    error: createPlatformError("validation_failed", { safeDetails: { reason } }),
  };
}

/** The media service didn't answer, or refused to authorize an upload. */
function uploadsUnavailable(): PlatformError {
  return createPlatformError("internal_error", {
    safeDetails: { reason: "uploads_unavailable" },
  });
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } | null {
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
      createdAt?: unknown;
      id?: unknown;
    };
    if (typeof value.createdAt !== "string" || typeof value.id !== "string") {
      return null;
    }
    const createdAt = new Date(value.createdAt);
    return Number.isNaN(createdAt.getTime()) ? null : { createdAt, id: value.id };
  } catch {
    return null;
  }
}

function encodeCursor(row: typeof schema.media.$inferSelect): string {
  return Buffer.from(
    JSON.stringify({ createdAt: row.createdAt.toISOString(), id: row.id }),
  ).toString("base64url");
}

async function usageCount(
  db: AppDb,
  schoolId: string,
  mediaId: string,
): Promise<number> {
  const rows = await db
    .select({ count: count(schema.mediaReferences.id) })
    .from(schema.mediaReferences)
    .where(
      and(
        eq(schema.mediaReferences.schoolId, schoolId),
        eq(schema.mediaReferences.mediaId, mediaId),
      ),
    );
  return Number(rows[0]?.count ?? 0);
}

/**
 * Replace references while the owning CourseLit resource is being saved.
 * Public media IDs are resolved inside the tenant transaction so callers
 * cannot attach another school's asset or leave a dangling reference.
 */
export async function reconcileMediaReferencesInTransaction(
  db: AppDb,
  schoolId: string,
  mediaPublicIds: readonly string[],
  resourceType: MediaResourceType,
  resourceInternalId: string,
  resourcePublicId: string,
  clock: Clock,
  options: {
    allowedKinds?: readonly MediaKind[];
    allowedMimeTypes?: readonly string[];
    allowedMimePrefixes?: readonly string[];
    parentResourceInternalId?: string | null;
    parentResourcePublicId?: string | null;
  } = {},
): Promise<{ ok: true } | { ok: false; error: PlatformError }> {
  if (mediaPublicIds.length > 100) return invalid("too_many_media_references");
  const uniqueIds = [...new Set(mediaPublicIds)];
  if (uniqueIds.length !== mediaPublicIds.length) {
    return invalid("duplicate_media_reference");
  }

  const mediaRows =
    uniqueIds.length === 0
      ? []
      : await db
          .select({
            id: schema.media.id,
            publicId: schema.media.publicId,
            kind: schema.media.kind,
            mimeType: schema.media.mimeType,
          })
          .from(schema.media)
          .where(
            and(
              eq(schema.media.schoolId, schoolId),
              eq(schema.media.status, "active"),
              inArray(schema.media.publicId, uniqueIds),
            ),
          );
  const allowedKinds = options.allowedKinds ?? ["image"];
  if (
    mediaRows.length !== uniqueIds.length ||
    mediaRows.some(
      (media) =>
        !allowedKinds.includes(media.kind) ||
        (options.allowedMimeTypes &&
          !options.allowedMimeTypes.includes(media.mimeType) &&
          !options.allowedMimePrefixes?.some((prefix) =>
            media.mimeType.startsWith(prefix),
          )),
    )
  ) {
    return { ok: false, error: createPlatformError("not_found") };
  }

  const now = clock.now();
  await db
    .delete(schema.mediaReferences)
    .where(
      and(
        eq(schema.mediaReferences.schoolId, schoolId),
        eq(schema.mediaReferences.resourceType, resourceType),
        eq(schema.mediaReferences.resourceInternalId, resourceInternalId),
      ),
    );
  if (mediaRows.length > 0) {
    await db.insert(schema.mediaReferences).values(
      mediaRows.map((media) => ({
        id: uuidv7(clock),
        schoolId,
        mediaId: media.id,
        resourceType,
        resourceInternalId,
        resourcePublicId,
        parentResourceInternalId: options.parentResourceInternalId ?? null,
        parentResourcePublicId: options.parentResourcePublicId ?? null,
        createdAt: now,
        updatedAt: now,
      })),
    );
  }
  return { ok: true };
}

/** Collects media identifiers from arbitrary stored content such as page
 * layouts, rich text documents, and media refs: `mediaId` values and URL-like
 * `url`/`src` strings that may point at a catalog asset. */
export function collectMediaCandidates(values: readonly unknown[]): {
  mediaIds: string[];
  urls: string[];
} {
  const mediaIds = new Set<string>();
  const urls = new Set<string>();
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== "object" || depth > 64) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (typeof value === "string") {
        const trimmed = value.trim();
        if (key === "mediaId" && trimmed) mediaIds.add(trimmed);
        if ((key === "url" || key === "src") && /^https?:\/\//.test(trimmed)) {
          urls.add(trimmed);
        }
      } else {
        visit(value, depth + 1);
      }
    }
  };
  for (const value of values) visit(value, 0);
  return { mediaIds: [...mediaIds], urls: [...urls] };
}

/** Replaces one resource's media references with the catalog assets found in
 * `values`. Unlike `reconcileMediaReferencesInTransaction`, unknown or
 * external media is ignored instead of rejected, because builder content may
 * embed third-party URLs (for example Unsplash) that never enter the library. */
export async function syncMediaReferencesForContent(
  db: AppDb,
  input: {
    schoolId: string;
    resourceType: MediaResourceType;
    resourceInternalId: string;
    resourcePublicId: string;
    /** What the resource belongs to, when its own ID says too little. */
    parentResourceId?: string | null;
    values: readonly unknown[];
  },
  clock: Clock,
): Promise<void> {
  const { mediaIds, urls } = collectMediaCandidates(input.values);
  const conditions = [];
  if (mediaIds.length > 0) conditions.push(inArray(schema.media.publicId, mediaIds));
  if (urls.length > 0) conditions.push(mediaLinkIn(urls));
  const mediaRows =
    conditions.length === 0
      ? []
      : await db
          .select({ id: schema.media.id })
          .from(schema.media)
          .where(
            and(
              eq(schema.media.schoolId, input.schoolId),
              eq(schema.media.status, "active"),
              or(...conditions),
            ),
          );
  await db
    .delete(schema.mediaReferences)
    .where(
      and(
        eq(schema.mediaReferences.schoolId, input.schoolId),
        eq(schema.mediaReferences.resourceType, input.resourceType),
        eq(schema.mediaReferences.resourceInternalId, input.resourceInternalId),
      ),
    );
  if (mediaRows.length === 0) return;
  const now = clock.now();
  await db.insert(schema.mediaReferences).values(
    [...new Set(mediaRows.map((row) => row.id))].map((mediaId) => ({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      mediaId,
      resourceType: input.resourceType,
      resourceInternalId: input.resourceInternalId,
      resourcePublicId: input.resourcePublicId,
      parentResourceInternalId: input.parentResourceId ?? null,
      parentResourcePublicId: input.parentResourceId ?? null,
      createdAt: now,
      updatedAt: now,
    })),
  );
}

export async function mediaIdsForRichTextContent(
  db: AppDb,
  schoolId: string,
  content: unknown,
): Promise<string[]> {
  let document = content;
  if (typeof content === "string") {
    try {
      document = JSON.parse(content) as unknown;
    } catch {
      return [];
    }
  }

  const sources = new Set<string>();
  const mediaIds = new Set<string>();
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    const attrs = record.attrs;
    if (
      record.type === "image" &&
      attrs &&
      typeof attrs === "object" &&
      !Array.isArray(attrs)
    ) {
      const imageAttrs = attrs as Record<string, unknown>;
      if (typeof imageAttrs.src === "string") sources.add(imageAttrs.src);
      if (typeof imageAttrs.mediaId === "string" && imageAttrs.mediaId.trim()) {
        mediaIds.add(imageAttrs.mediaId.trim());
      }
    }
    if (Array.isArray(record.content)) {
      for (const child of record.content) visit(child);
    }
  };
  visit(document);
  if (sources.size === 0 && mediaIds.size === 0) return [];

  const sourceConditions = [];
  if (sources.size > 0) {
    sourceConditions.push(inArray(schema.media.canonicalUrl, [...sources]));
  }
  if (mediaIds.size > 0) {
    sourceConditions.push(inArray(schema.media.publicId, [...mediaIds]));
  }

  const rows = await db
    .select({ publicId: schema.media.publicId })
    .from(schema.media)
    .where(
      and(
        eq(schema.media.schoolId, schoolId),
        eq(schema.media.status, "active"),
        eq(schema.media.kind, "image"),
        or(...sourceConditions),
      ),
    );
  return rows.map((row) => row.publicId);
}

/**
 * The files to attach to a post or comment: the ones its author chose plus the
 * images in its text. A learner attaches only their own uploads and what is
 * already on the post or comment; knowing another file's ID is not enough,
 * because attaching a file hands out its link. Choosing any other file is
 * refused, and another person's image in the text is shown but not attached.
 * Pass a null `learnerAccountId` for the school's team, who may attach any
 * file of the school.
 */
export async function communityMediaToAttach(
  db: AppDb,
  input: {
    schoolId: string;
    learnerAccountId: string | null;
    resourceInternalId: string;
    chosen: readonly string[];
    inText: readonly string[];
  },
): Promise<{ ok: true; value: string[] } | { ok: false; error: PlatformError }> {
  const ids = [...new Set([...input.chosen, ...input.inText])];
  if (input.learnerAccountId === null || ids.length === 0) return { ok: true, value: ids };
  const rows = await db
    .selectDistinct({ publicId: schema.media.publicId })
    .from(schema.media)
    .leftJoin(
      schema.mediaReferences,
      and(
        eq(schema.mediaReferences.mediaId, schema.media.id),
        eq(schema.mediaReferences.schoolId, input.schoolId),
        eq(schema.mediaReferences.resourceType, "community_content"),
        eq(schema.mediaReferences.resourceInternalId, input.resourceInternalId),
      ),
    )
    .where(
      and(
        eq(schema.media.schoolId, input.schoolId),
        inArray(schema.media.publicId, ids),
        or(
          eq(schema.media.createdBySchoolAccountId, input.learnerAccountId),
          isNotNull(schema.mediaReferences.id),
        ),
      ),
    );
  const allowed = new Set(rows.map((row) => row.publicId));
  if (input.chosen.some((id) => !allowed.has(id))) {
    return { ok: false, error: createPlatformError("not_found") };
  }
  return { ok: true, value: ids.filter((id) => allowed.has(id)) };
}

/**
 * Whether member-written content can be saved: its document is well formed and
 * its images are embedded, in the school's media library or, when editing,
 * already in the stored content.
 */
export async function communityContentAccepted(
  db: AppDb,
  schoolId: string,
  content: string,
  stored = "",
): Promise<boolean> {
  if (!isWellFormedCommunityContent(content)) return false;
  const kept = new Set(communityImageUrls(stored));
  const urls = communityImageUrls(content).filter(
    (url) => !kept.has(url) && !/^data:image\//i.test(url),
  );
  if (urls.length === 0) return true;
  const rows = await db
    .select({ url: schema.media.canonicalUrl, thumbnailUrl: schema.media.thumbnailUrl })
    .from(schema.media)
    .where(
      and(
        eq(schema.media.schoolId, schoolId),
        eq(schema.media.status, "active"),
        or(
          inArray(schema.media.canonicalUrl, urls),
          inArray(schema.media.thumbnailUrl, urls),
        ),
      ),
    );
  const known = new Set(rows.flatMap((row) => [row.url, row.thumbnailUrl]));
  return urls.every((url) => known.has(url));
}

async function mediaForSchool(
  db: AppDb,
  schoolId: string,
  mediaPublicId: string,
  includeDeleting = false,
) {
  const rows = await db
    .select()
    .from(schema.media)
    .where(
      and(
        eq(schema.media.schoolId, schoolId),
        eq(schema.media.publicId, mediaPublicId),
        ...(includeDeleting ? [] : [eq(schema.media.status, "active")]),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Checks an upload, admits it into the school's storage, then seals it
 * (docs/wip/plan-limits.md, S1). Order matters: MediaLit's seal and delete
 * aren't scoped to a group, so the group is checked on the unsealed upload
 * before anything is sealed or deleted. The upload is admitted at its
 * unsealed size, so nothing that can't fit is sealed; the seal may then
 * change the size (WebP), and the returned asset carries the sealed size,
 * which the caller stores. The returned hold keeps the space until the
 * caller saves the media row and calls `gate.release`.
 */
async function inspectAdmitSeal(
  db: AppDb,
  client: MediaLitClient,
  gate: StorageGate,
  input: {
    schoolId: string;
    uploadId: string;
    uploader: Uploader;
    /** What the upload was authorized for. The media service took the file,
     * its type and its access from the browser, so all are checked again. */
    grant: MediaUploadGrant;
  },
): Promise<
  | { ok: true; asset: MediaLitAsset; holdId: string }
  | { ok: false; error: PlatformError }
> {
  const notReady = {
    ok: false as const,
    error: createPlatformError("validation_failed", {
      safeDetails: { reason: "upload_not_ready" },
    }),
  };
  let pending: MediaLitAsset;
  try {
    pending = await client.inspectUpload({
      schoolId: input.schoolId,
      uploadId: input.uploadId,
    });
  } catch {
    return notReady;
  }
  if (pending.group !== input.schoolId) return invalid("media_school_mismatch");
  // A file the school already keeps isn't an upload waiting to be saved, so it
  // is never discarded here, whatever the checks below say about it.
  const [registered] = await db
    .select({ id: schema.media.id })
    .from(schema.media)
    .where(
      and(
        eq(schema.media.schoolId, input.schoolId),
        inArray(schema.media.mediaLitId, [input.uploadId, pending.mediaLitId]),
      ),
    )
    .limit(1);
  if (registered) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "media_already_registered" },
      }),
    };
  }
  const discard = () =>
    client
      .discardUpload({ schoolId: input.schoolId, uploadId: input.uploadId })
      .catch(() => {});
  let rejected = assetRejection(pending, input.grant);
  const maxBytes = maxBytesForPurpose(input.grant.purpose);
  if (!rejected && maxBytes !== null && pending.byteSize > maxBytes) {
    rejected = "file_too_large";
  }
  const { purpose, accessPolicy } = input.grant;
  if (!rejected && needsContentCheck(pending.mimeType, purpose, accessPolicy)) {
    let head: Uint8Array;
    try {
      head = await client.readUploadHead({ upload: pending, maxBytes: MEDIA_HEAD_BYTES });
    } catch {
      // Not the file's fault: it stays, so saving it can be tried again.
      return notReady;
    }
    if (!contentMatchesType(head, pending.mimeType, purpose, accessPolicy)) {
      rejected = "media_content_mismatch";
    }
  }
  if (rejected) {
    await discard();
    return invalid(rejected);
  }
  const admitted = await gate.admit(input.schoolId, input.uploader, pending.byteSize);
  if (!admitted.ok) {
    await discard();
    return admitted;
  }
  let asset: MediaLitAsset;
  try {
    asset = await client.finalizeUpload({
      schoolId: input.schoolId,
      uploadId: input.uploadId,
      processing:
        input.uploader.kind === "staff"
          ? STAFF_MEDIA_PROCESSING
          : LEARNER_MEDIA_PROCESSING,
    });
  } catch {
    await gate.release(admitted.holdId);
    return notReady;
  }
  if (asset.group !== input.schoolId) {
    await gate.release(admitted.holdId);
    return invalid("media_school_mismatch");
  }
  const sealedRejection = assetRejection(asset, input.grant);
  if (sealedRejection) {
    await client
      .deleteAsset({ schoolId: input.schoolId, mediaLitId: asset.mediaLitId })
      .catch(() => {});
    await gate.release(admitted.holdId);
    return invalid(sealedRejection);
  }
  // The seal can change the size: MediaLit converts images to WebP then and
  // keeps the WebP even when it is larger than the original. The row stores
  // the sealed size, so the hold is resized to it and must still fit, or the
  // asset is deleted. Resizing also renews the hold, which a slow seal can
  // outlast.
  const resized = await gate.resize(
    input.schoolId,
    input.uploader,
    admitted.holdId,
    asset.byteSize,
  );
  if (!resized.ok) {
    await client
      .deleteAsset({ schoolId: input.schoolId, mediaLitId: asset.mediaLitId })
      .catch(() => {});
    await gate.release(admitted.holdId);
    return resized;
  }
  return { ok: true, asset, holdId: admitted.holdId };
}

/** The basic shape every stored asset must have. */
function assetIsComplete(asset: MediaLitAsset): boolean {
  return Boolean(
    asset.mediaLitId &&
      asset.canonicalUrl &&
      asset.fileName &&
      asset.mimeType &&
      Number.isSafeInteger(asset.byteSize) &&
      asset.byteSize >= 1,
  );
}

function unsupportedTypeReason(purpose: MediaResourceType): string {
  if (purpose === "school_branding") return "unsupported_branding_type";
  if (purpose === "learner_avatar") return "unsupported_avatar_type";
  if (purpose === "community_content") return "unsupported_community_media_type";
  return "unsupported_media_type";
}

/** Why a file can't be uploaded for this purpose, going by what the client
 * says about it, or null. */
function declaredFileRefusal(
  file: { mimeType: string; byteSize: number },
  grant: MediaUploadGrant,
): string | null {
  if (!mediaTypeAllowed(file.mimeType, grant.purpose, grant.accessPolicy)) {
    return unsupportedTypeReason(grant.purpose);
  }
  const maxBytes = maxBytesForPurpose(grant.purpose);
  return maxBytes !== null && file.byteSize > maxBytes ? "file_too_large" : null;
}

/** Why a stored file isn't what was authorized, or null. */
function assetRejection(asset: MediaLitAsset, grant: MediaUploadGrant): string | null {
  if (!assetIsComplete(asset)) return "invalid_media_asset";
  if (!mediaTypeAllowed(asset.mimeType, grant.purpose, grant.accessPolicy)) {
    return unsupportedTypeReason(grant.purpose);
  }
  return asset.accessPolicy === grant.accessPolicy ? null : "media_access_mismatch";
}

export async function authorizeMediaUpload(
  ctx: Ctx,
  client: MediaLitClient,
  gate: StorageGate,
  clock: Clock,
  input: {
    fileName: string;
    mimeType: string;
    byteSize: number;
    purpose: MediaResourceType;
    accessPolicy: MediaAccessPolicy;
  },
): Promise<
  { ok: true; value: StaffUploadAuthorizationDto } | { ok: false; error: PlatformError }
> {
  if (!has(ctx, "media:write")) {
    return { ok: false, error: createPlatformError("forbidden") };
  }
  if (!input.fileName.trim() || input.fileName.length > 255)
    return invalid("invalid_file_name");
  if (!input.mimeType.trim() || input.mimeType.length > 200)
    return invalid("invalid_mime_type");
  // The largest file is the plan's `max_upload_bytes`, checked by the gate.
  if (!Number.isSafeInteger(input.byteSize) || input.byteSize < 1) {
    return invalid("invalid_file_size");
  }
  const refusal = declaredFileRefusal(input, input);
  if (refusal) return invalid(refusal);
  const refused = await gate.reserve(ctx.tenantId!, { kind: "staff" }, input.byteSize);
  if (refused) return { ok: false, error: refused };
  const expiresAt = new Date(clock.now().getTime() + 10 * 60 * 1000);
  try {
    const authorization = await client.authorizeUpload({
      ...input,
      expiresAt,
      schoolId: ctx.tenantId!,
    });
    return {
      ok: true,
      value: {
        uploadId: authorization.uploadId,
        uploadUrl: authorization.uploadUrl,
        uploadProtocol: authorization.uploadProtocol,
        uploadMethod: authorization.uploadMethod,
        uploadHeaders: authorization.uploadHeaders,
        uploadFields: authorization.uploadFields,
        expiresAt: serializeDate(authorization.expiresAt),
        authorizationToken: signMediaUploadToken(ctx.tenantId!, input, clock.now()),
      },
    };
  } catch {
    return { ok: false, error: uploadsUnavailable() };
  }
}

export async function finalizeMediaUpload(
  db: AppDb,
  ctx: Ctx,
  publicSchoolId: string,
  client: MediaLitClient,
  gate: StorageGate,
  clock: Clock,
  input: {
    uploadId: string;
    /** From `authorizeMediaUpload`: decides the purpose and the access. */
    authorizationToken: string;
    altText: string;
    caption: string;
    /** Optional; anything but the authorized access is refused. */
    accessPolicy?: MediaAccessPolicy;
  },
): Promise<{ ok: true; value: MediaDto } | { ok: false; error: PlatformError }> {
  if (!has(ctx, "media:write")) {
    return { ok: false, error: createPlatformError("forbidden") };
  }
  const grant = verifyMediaUploadToken(
    input.authorizationToken,
    ctx.tenantId!,
    clock.now(),
  );
  if (!grant) return invalid("invalid_upload_authorization");
  if (input.accessPolicy !== undefined && input.accessPolicy !== grant.accessPolicy) {
    return invalid("media_access_mismatch");
  }
  const sealed = await inspectAdmitSeal(db, client, gate, {
    schoolId: ctx.tenantId!,
    uploadId: input.uploadId,
    uploader: { kind: "staff" },
    grant,
  });
  if (!sealed.ok) return sealed;
  const asset = sealed.asset;
  try {
    const duplicate = await db
      .select({ id: schema.media.id })
      .from(schema.media)
      .where(
        and(
          eq(schema.media.schoolId, ctx.tenantId!),
          eq(schema.media.mediaLitId, asset.mediaLitId),
        ),
      )
      .limit(1);
    if (duplicate[0]) {
      return {
        ok: false,
        error: createPlatformError("conflict", {
          safeDetails: { reason: "media_already_registered" },
        }),
      };
    }
    const now = clock.now();
    const row = {
      id: uuidv7(clock),
      publicId: createPublicId("med", clock),
      schoolId: ctx.tenantId!,
      mediaLitId: asset.mediaLitId,
      mediaLitGroup: null,
      canonicalUrl: asset.canonicalUrl,
      thumbnailUrl: asset.thumbnailUrl,
      fileName: asset.fileName,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      width: asset.width,
      height: asset.height,
      kind: kindForMime(asset.mimeType),
      category: "library" as const,
      altText: input.altText,
      caption: input.caption,
      accessPolicy: grant.accessPolicy,
      status: "active" as const,
      createdBy: ctx.principalId,
      createdBySchoolAccountId: null,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await db.transaction(async (tx) => {
        await tx.insert(schema.media).values(row);
        await tx.insert(schema.auditEvents).values({
          id: uuidv7(clock),
          schoolId: ctx.tenantId,
          actorId: ctx.principalId,
          action: "media.created",
          resourceType: "media",
          resourceId: row.publicId,
          requestId: ctx.requestId,
          createdAt: now,
        });
      });
    } catch (error) {
      if (isUniqueViolation(error, "media_school_media_lit_uidx")) {
        return {
          ok: false,
          error: createPlatformError("conflict", {
            safeDetails: { reason: "media_already_registered" },
          }),
        };
      }
      throw error;
    }
    return { ok: true, value: toDto(row, publicSchoolId, 0) };
  } finally {
    await gate.release(sealed.holdId);
  }
}

const COMMUNITY_MEDIA_KINDS: readonly MediaKind[] = ["image", "video", "document"];

/** What learners' own uploads are for: always private in a community,
 * whatever the client asks for (S24), and public for a profile photo. */
const LEARNER_COMMUNITY_GRANT: MediaUploadGrant = {
  purpose: "community_content",
  accessPolicy: "private",
};
const LEARNER_AVATAR_GRANT: MediaUploadGrant = {
  purpose: "learner_avatar",
  accessPolicy: "public",
};

function isCommunityMediaKind(kind: MediaKind): boolean {
  return COMMUNITY_MEDIA_KINDS.includes(kind);
}

export async function authorizeLearnerCommunityMediaUpload(
  viewer: LearnerMediaViewer,
  client: MediaLitClient,
  gate: StorageGate,
  clock: Clock,
  input: {
    fileName: string;
    mimeType: string;
    byteSize: number;
    accessPolicy: MediaAccessPolicy;
  },
): Promise<
  { ok: true; value: UploadAuthorizationDto } | { ok: false; error: PlatformError }
> {
  if (!input.fileName.trim() || input.fileName.length > 255)
    return invalid("invalid_file_name");
  if (!input.mimeType.trim() || input.mimeType.length > 200)
    return invalid("invalid_mime_type");
  const refusal = declaredFileRefusal(input, LEARNER_COMMUNITY_GRANT);
  if (refusal) return invalid(refusal);
  if (
    !Number.isSafeInteger(input.byteSize) ||
    input.byteSize < 1 ||
    input.byteSize > 100_000_000
  ) {
    return invalid("invalid_file_size");
  }
  const refused = await gate.reserve(
    viewer.schoolId,
    { kind: "learner", schoolAccountId: viewer.schoolAccountId ?? viewer.learnerId },
    input.byteSize,
  );
  if (refused) return { ok: false, error: refused };
  const expiresAt = new Date(clock.now().getTime() + 10 * 60 * 1000);
  try {
    const authorization = await client.authorizeUpload({
      ...input,
      ...LEARNER_COMMUNITY_GRANT,
      schoolId: viewer.schoolId,
      expiresAt,
    });
    return {
      ok: true,
      value: {
        uploadId: authorization.uploadId,
        uploadUrl: authorization.uploadUrl,
        uploadProtocol: authorization.uploadProtocol,
        uploadMethod: authorization.uploadMethod,
        uploadHeaders: authorization.uploadHeaders,
        uploadFields: authorization.uploadFields,
        expiresAt: serializeDate(authorization.expiresAt),
      },
    };
  } catch {
    return { ok: false, error: uploadsUnavailable() };
  }
}

export async function authorizeLearnerAvatarUpload(
  viewer: LearnerMediaViewer,
  client: MediaLitClient,
  gate: StorageGate,
  clock: Clock,
  input: { fileName: string; mimeType: string; byteSize: number },
): Promise<
  { ok: true; value: UploadAuthorizationDto } | { ok: false; error: PlatformError }
> {
  if (!input.fileName.trim() || input.fileName.length > 255) {
    return invalid("invalid_file_name");
  }
  if (!input.mimeType.trim() || input.mimeType.length > 200) {
    return invalid("invalid_mime_type");
  }
  if (!Number.isSafeInteger(input.byteSize) || input.byteSize < 1) {
    return invalid("invalid_file_size");
  }
  const refusal = declaredFileRefusal(input, LEARNER_AVATAR_GRANT);
  if (refusal) return invalid(refusal);
  const refused = await gate.reserve(
    viewer.schoolId,
    { kind: "learner", schoolAccountId: viewer.schoolAccountId ?? viewer.learnerId },
    input.byteSize,
  );
  if (refused) return { ok: false, error: refused };
  const expiresAt = new Date(clock.now().getTime() + 10 * 60 * 1000);
  try {
    const authorization = await client.authorizeUpload({
      ...input,
      ...LEARNER_AVATAR_GRANT,
      schoolId: viewer.schoolId,
      expiresAt,
    });
    return {
      ok: true,
      value: {
        uploadId: authorization.uploadId,
        uploadUrl: authorization.uploadUrl,
        uploadProtocol: authorization.uploadProtocol,
        uploadMethod: authorization.uploadMethod,
        uploadHeaders: authorization.uploadHeaders,
        uploadFields: authorization.uploadFields,
        expiresAt: serializeDate(authorization.expiresAt),
      },
    };
  } catch {
    return { ok: false, error: uploadsUnavailable() };
  }
}

export async function finalizeLearnerAvatarUpload(
  db: AppDb,
  viewer: LearnerMediaViewer,
  publicSchoolId: string,
  client: MediaLitClient,
  gate: StorageGate,
  clock: Clock,
  requestId: string,
  input: { uploadId: string; altText: string; caption: string },
): Promise<{ ok: true; value: MediaDto } | { ok: false; error: PlatformError }> {
  const sealed = await inspectAdmitSeal(db, client, gate, {
    schoolId: viewer.schoolId,
    uploadId: input.uploadId,
    uploader: { kind: "learner", schoolAccountId: viewer.schoolAccountId ?? viewer.learnerId },
    grant: LEARNER_AVATAR_GRANT,
  });
  if (!sealed.ok) return sealed;
  const asset = sealed.asset;
  try {
    const duplicate = await db
      .select({ id: schema.media.id })
      .from(schema.media)
      .where(
        and(
          eq(schema.media.schoolId, viewer.schoolId),
          eq(schema.media.mediaLitId, asset.mediaLitId),
        ),
      )
      .limit(1);
    if (duplicate[0]) {
      return {
        ok: false,
        error: createPlatformError("conflict", {
          safeDetails: { reason: "media_already_registered" },
        }),
      };
    }
    const now = clock.now();
    const row = {
      id: uuidv7(clock),
      publicId: createPublicId("med", clock),
      schoolId: viewer.schoolId,
      mediaLitId: asset.mediaLitId,
      mediaLitGroup: null,
      canonicalUrl: asset.canonicalUrl,
      thumbnailUrl: asset.thumbnailUrl,
      fileName: asset.fileName,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      width: asset.width,
      height: asset.height,
      kind: "image" as const,
      category: "user_uploads" as const,
      altText: input.altText,
      caption: input.caption,
      accessPolicy: "public" as const,
      status: "active" as const,
      createdBy: null,
      createdBySchoolAccountId: viewer.schoolAccountId ?? viewer.learnerId,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await db.transaction(async (tx) => {
        await tx.insert(schema.media).values(row);
        await tx.insert(schema.auditEvents).values({
          id: uuidv7(clock),
          schoolId: viewer.schoolId,
          actorId: viewer.learnerPublicId,
          action: "media.created",
          resourceType: "media",
          resourceId: row.publicId,
          requestId,
          createdAt: now,
        });
      });
    } catch (error) {
      if (isUniqueViolation(error, "media_school_media_lit_uidx")) {
        return {
          ok: false,
          error: createPlatformError("conflict", {
            safeDetails: { reason: "media_already_registered" },
          }),
        };
      }
      throw error;
    }
    return { ok: true, value: toDto(row, publicSchoolId, 0) };
  } finally {
    await gate.release(sealed.holdId);
  }
}

export async function finalizeLearnerCommunityMediaUpload(
  db: AppDb,
  viewer: LearnerMediaViewer,
  publicSchoolId: string,
  client: MediaLitClient,
  gate: StorageGate,
  clock: Clock,
  requestId: string,
  input: { uploadId: string; altText: string; caption: string },
): Promise<{ ok: true; value: MediaDto } | { ok: false; error: PlatformError }> {
  const sealed = await inspectAdmitSeal(db, client, gate, {
    schoolId: viewer.schoolId,
    uploadId: input.uploadId,
    uploader: { kind: "learner", schoolAccountId: viewer.schoolAccountId ?? viewer.learnerId },
    grant: LEARNER_COMMUNITY_GRANT,
  });
  if (!sealed.ok) return sealed;
  const asset = sealed.asset;
  const kind = kindForMime(asset.mimeType);
  try {
    const duplicate = await db
      .select({ id: schema.media.id })
      .from(schema.media)
      .where(
        and(
          eq(schema.media.schoolId, viewer.schoolId),
          eq(schema.media.mediaLitId, asset.mediaLitId),
        ),
      )
      .limit(1);
    if (duplicate[0]) {
      return {
        ok: false,
        error: createPlatformError("conflict", {
          safeDetails: { reason: "media_already_registered" },
        }),
      };
    }
    const now = clock.now();
    const row = {
      id: uuidv7(clock),
      publicId: createPublicId("med", clock),
      schoolId: viewer.schoolId,
      mediaLitId: asset.mediaLitId,
      mediaLitGroup: null,
      canonicalUrl: asset.canonicalUrl,
      thumbnailUrl: asset.thumbnailUrl,
      fileName: asset.fileName,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      width: asset.width,
      height: asset.height,
      kind,
      category: "user_uploads" as const,
      altText: input.altText,
      caption: input.caption,
      accessPolicy: "private" as const,
      status: "active" as const,
      createdBy: null,
      createdBySchoolAccountId: viewer.schoolAccountId ?? viewer.learnerId,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await db.transaction(async (tx) => {
        await tx.insert(schema.media).values(row);
        await tx.insert(schema.auditEvents).values({
          id: uuidv7(clock),
          schoolId: viewer.schoolId,
          actorId: viewer.learnerPublicId,
          action: "media.created",
          resourceType: "media",
          resourceId: row.publicId,
          requestId,
          createdAt: now,
        });
      });
    } catch (error) {
      if (isUniqueViolation(error, "media_school_media_lit_uidx")) {
        return {
          ok: false,
          error: createPlatformError("conflict", {
            safeDetails: { reason: "media_already_registered" },
          }),
        };
      }
      throw error;
    }
    return { ok: true, value: toDto(row, publicSchoolId, 0) };
  } finally {
    await gate.release(sealed.holdId);
  }
}

export async function listLearnerCommunityMedia(
  db: AppDb,
  viewer: LearnerMediaViewer,
  publicSchoolId: string,
  input: { search?: string; cursor?: string; limit: number },
): Promise<
  | { ok: true; value: { items: MediaDto[]; nextCursor: string | null } }
  | { ok: false; error: PlatformError }
> {
  const conditions = [
    eq(schema.media.schoolId, viewer.schoolId),
    eq(schema.media.createdBySchoolAccountId, viewer.schoolAccountId ?? viewer.learnerId),
    eq(schema.media.status, "active"),
  ];
  const search = input.search?.trim();
  if (search) {
    const term = `%${search.replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
    conditions.push(
      or(ilike(schema.media.fileName, term), ilike(schema.media.mimeType, term))!,
    );
  }
  if (input.cursor) {
    const cursor = decodeCursor(input.cursor);
    if (!cursor) return invalid("invalid_cursor");
    conditions.push(
      or(
        lt(schema.media.createdAt, cursor.createdAt),
        and(
          eq(schema.media.createdAt, cursor.createdAt),
          lt(schema.media.id, cursor.id),
        ),
      )!,
    );
  }
  const rows = await db
    .select()
    .from(schema.media)
    .where(and(...conditions))
    .orderBy(desc(schema.media.createdAt), desc(schema.media.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  const counts = await Promise.all(
    page.map((row) => usageCount(db, viewer.schoolId, row.id)),
  );
  return {
    ok: true,
    value: {
      items: page.map((row, index) => toDto(row, publicSchoolId, counts[index] ?? 0)),
      nextCursor:
        rows.length > input.limit && page.at(-1) ? encodeCursor(page.at(-1)!) : null,
    },
  };
}

export async function listMedia(
  db: AppDb,
  ctx: Ctx,
  publicSchoolId: string,
  input: {
    search?: string;
    cursor?: string;
    limit: number;
    category?: MediaCategory;
    accessPolicy?: MediaAccessPolicy;
  },
): Promise<
  | { ok: true; value: { items: MediaDto[]; nextCursor: string | null } }
  | { ok: false; error: PlatformError }
> {
  if (!has(ctx, "media:read")) {
    return { ok: false, error: createPlatformError("forbidden") };
  }
  const conditions = [
    eq(schema.media.schoolId, ctx.tenantId!),
    eq(schema.media.status, "active"),
    eq(schema.media.category, input.category ?? "library"),
  ];
  if (input.accessPolicy) {
    conditions.push(eq(schema.media.accessPolicy, input.accessPolicy));
  }
  const search = input.search?.trim();
  if (search) {
    const term = `%${search.replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
    conditions.push(
      or(ilike(schema.media.fileName, term), ilike(schema.media.mimeType, term))!,
    );
  }
  if (input.cursor) {
    const cursor = decodeCursor(input.cursor);
    if (!cursor) return invalid("invalid_cursor");
    conditions.push(
      or(
        lt(schema.media.createdAt, cursor.createdAt),
        and(
          eq(schema.media.createdAt, cursor.createdAt),
          lt(schema.media.id, cursor.id),
        ),
      )!,
    );
  }
  const rows = await db
    .select()
    .from(schema.media)
    .where(and(...conditions))
    .orderBy(desc(schema.media.createdAt), desc(schema.media.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  const counts = await Promise.all(
    page.map((row) => usageCount(db, ctx.tenantId!, row.id)),
  );
  return {
    ok: true,
    value: {
      items: page.map((row, index) => toDto(row, publicSchoolId, counts[index] ?? 0)),
      nextCursor:
        rows.length > input.limit && page.at(-1) ? encodeCursor(page.at(-1)!) : null,
    },
  };
}

export async function getMedia(
  db: AppDb,
  ctx: Ctx,
  publicSchoolId: string,
  mediaPublicId: string,
): Promise<{ ok: true; value: MediaDto } | { ok: false; error: PlatformError }> {
  if (!has(ctx, "media:read")) {
    return { ok: false, error: createPlatformError("forbidden") };
  }
  const row = await mediaForSchool(db, ctx.tenantId!, mediaPublicId);
  if (!row) return { ok: false, error: createPlatformError("not_found") };
  return {
    ok: true,
    value: toDto(row, publicSchoolId, await usageCount(db, ctx.tenantId!, row.id)),
  };
}

export async function updateMedia(
  db: AppDb,
  ctx: Ctx,
  publicSchoolId: string,
  mediaPublicId: string,
  input: { altText?: string; caption?: string; accessPolicy?: MediaAccessPolicy },
  clock: Clock,
): Promise<{ ok: true; value: MediaDto } | { ok: false; error: PlatformError }> {
  if (!has(ctx, "media:write")) {
    return { ok: false, error: createPlatformError("forbidden") };
  }
  return db.transaction(async (tx) => {
    const row = await mediaForSchool(tx as AppDb, ctx.tenantId!, mediaPublicId);
    if (!row) return { ok: false as const, error: createPlatformError("not_found") };
    if (
      input.accessPolicy === "public" &&
      row.accessPolicy !== "public" &&
      !mayBePublic(row.mimeType)
    ) {
      return invalid("unsupported_public_type");
    }
    const now = clock.now();
    const next = {
      altText: input.altText ?? row.altText,
      caption: input.caption ?? row.caption,
      accessPolicy: input.accessPolicy ?? row.accessPolicy,
      updatedAt: now,
    };
    await tx.update(schema.media).set(next).where(eq(schema.media.id, row.id));
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: ctx.tenantId,
      actorId: ctx.principalId,
      action: "media.updated",
      resourceType: "media",
      resourceId: row.publicId,
      requestId: ctx.requestId,
      createdAt: now,
    });
    return {
      ok: true as const,
      value: toDto(
        { ...row, ...next },
        publicSchoolId,
        await usageCount(tx as AppDb, ctx.tenantId!, row.id),
      ),
    };
  });
}

export async function listMediaReferences(
  db: AppDb,
  ctx: Ctx,
  mediaPublicId: string,
): Promise<
  { ok: true; value: MediaReferenceDto[] } | { ok: false; error: PlatformError }
> {
  if (!has(ctx, "media:read")) {
    return { ok: false, error: createPlatformError("forbidden") };
  }
  const mediaRow = await mediaForSchool(db, ctx.tenantId!, mediaPublicId, true);
  if (!mediaRow) return { ok: false, error: createPlatformError("not_found") };
  const rows = await db
    .select()
    .from(schema.mediaReferences)
    .where(
      and(
        eq(schema.mediaReferences.schoolId, ctx.tenantId!),
        eq(schema.mediaReferences.mediaId, mediaRow.id),
      ),
    )
    .orderBy(asc(schema.mediaReferences.createdAt));
  return {
    ok: true,
    value: rows.map((row) => ({
      resourceType: row.resourceType as MediaResourceType,
      resourceId: row.resourcePublicId,
      parentResourceId: row.parentResourcePublicId,
    })),
  };
}

/**
 * Deletes an entry's file at the media service. An entry moved from an older
 * school may name a file that is gone or isn't the school's; then only the
 * entry goes.
 */
async function deleteMediaFile(
  client: MediaLitClient,
  schoolId: string,
  media: { mediaLitId: string; mediaLitGroup: string | null },
): Promise<void> {
  const file = { schoolId, mediaLitId: media.mediaLitId };
  try {
    if (!isAssetOfMedia(await client.getAsset(file), media, schoolId)) return;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "medialit_request_failed_404") return;
    // An answer without the file's details can't be checked: a moved file is
    // left where it is, the school's own upload is deleted.
    if (!message.startsWith("medialit_invalid_")) throw error;
    if (media.mediaLitGroup !== null) return;
  }
  await client.deleteAsset(file);
}

export async function deleteMedia(
  db: AppDb,
  ctx: Ctx,
  client: MediaLitClient,
  mediaPublicId: string,
  clock: Clock,
): Promise<{ ok: true } | { ok: false; error: PlatformError }> {
  if (!has(ctx, "media:delete")) {
    return { ok: false, error: createPlatformError("forbidden") };
  }
  const row = await mediaForSchool(db, ctx.tenantId!, mediaPublicId, true);
  if (!row) return { ok: false, error: createPlatformError("not_found") };
  const references = await db
    .select({ id: schema.mediaReferences.id })
    .from(schema.mediaReferences)
    .where(
      and(
        eq(schema.mediaReferences.schoolId, ctx.tenantId!),
        eq(schema.mediaReferences.mediaId, row.id),
      ),
    )
    .limit(1);
  if (references[0]) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: "media_in_use" },
      }),
    };
  }
  await db
    .update(schema.media)
    .set({ status: "deleting", updatedAt: clock.now() })
    .where(eq(schema.media.id, row.id));
  try {
    await deleteMediaFile(client, ctx.tenantId!, row);
  } catch {
    // The file is still there: back in the library, so it can be tried again.
    await db
      .update(schema.media)
      .set({ status: "active", updatedAt: clock.now() })
      .where(eq(schema.media.id, row.id));
    return { ok: false, error: createPlatformError("internal_error") };
  }
  await db.transaction(async (tx) => {
    await tx.delete(schema.media).where(eq(schema.media.id, row.id));
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: ctx.tenantId,
      actorId: ctx.principalId,
      action: "media.deleted",
      resourceType: "media",
      resourceId: row.publicId,
      requestId: ctx.requestId,
      createdAt: clock.now(),
    });
  });
  return { ok: true };
}

/** Deletes the given catalog assets that no resource references anymore.
 * Runs after the owning resource is deleted, outside its transaction, so a
 * failure here never undoes that deletion; an asset the media service cannot
 * remove simply stays in the library. */
export async function deleteUnreferencedMedia(
  db: AppDb,
  client: MediaLitClient,
  input: {
    schoolId: string;
    mediaIds: readonly string[];
    actorId: string;
    requestId: string;
  },
  clock: Clock,
): Promise<void> {
  for (const mediaId of new Set(input.mediaIds)) {
    // Claiming the asset only while it is unused means a concurrent save
    // either references it first and keeps it, or no longer sees it as active.
    const [claimed] = await db
      .update(schema.media)
      .set({ status: "deleting", updatedAt: clock.now() })
      .where(
        and(
          eq(schema.media.id, mediaId),
          eq(schema.media.schoolId, input.schoolId),
          eq(schema.media.status, "active"),
          notExists(
            db
              .select({ id: schema.mediaReferences.id })
              .from(schema.mediaReferences)
              .where(eq(schema.mediaReferences.mediaId, schema.media.id)),
          ),
        ),
      )
      .returning();
    if (!claimed) continue;
    try {
      await deleteMediaFile(client, input.schoolId, claimed);
    } catch {
      await db
        .update(schema.media)
        .set({ status: "active", updatedAt: clock.now() })
        .where(eq(schema.media.id, claimed.id));
      continue;
    }
    await db.transaction(async (tx) => {
      await tx.delete(schema.media).where(eq(schema.media.id, claimed.id));
      await tx.insert(schema.auditEvents).values({
        id: uuidv7(clock),
        schoolId: input.schoolId,
        actorId: input.actorId,
        action: "media.deleted",
        resourceType: "media",
        resourceId: claimed.publicId,
        requestId: input.requestId,
        createdAt: clock.now(),
      });
    });
  }
}

export function digestMediaUploadToken(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
