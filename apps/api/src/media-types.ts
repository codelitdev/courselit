import {
  LEARNER_AVATAR_MAX_BYTES,
  LEARNER_AVATAR_MIME_TYPES,
  SCHOOL_BRANDING_IMAGE_MAX_BYTES,
} from "@courselit/api-contract";
import type { MediaAccessPolicy, MediaResourceType } from "./media.js";

/**
 * Which files each upload purpose takes. This is the only place that says so:
 * authorizing an upload and saving it both ask `mediaTypeAllowed`, and saving
 * also reads the file's first bytes with `contentMatchesType`.
 */

/** How many bytes from the start of a file `contentMatchesType` needs. */
export const MEDIA_HEAD_BYTES = 4096;

const SVG = "image/svg+xml";

/** The type without parameters, in lower case. */
export function normalizeMimeType(mimeType: string): string {
  return mimeType.split(";", 1)[0]!.trim().toLowerCase();
}

/** Types a browser runs or renders as a document when their URL is opened. */
export function isActiveContentType(mimeType: string): boolean {
  const type = normalizeMimeType(mimeType);
  return (
    type === "text/html" ||
    type === "text/xsl" ||
    type.endsWith("/xml") ||
    type.endsWith("+xml") ||
    /\/(?:x-)?(?:java|ecma|j|live)script/.test(type) ||
    type.startsWith("multipart/")
  );
}

type TypeTest = (type: string) => boolean;

/** Raster images every browser shows. */
const WEB_IMAGE: TypeTest = (type) => /^image\/(?:png|jpe?g|webp|gif|avif)$/.test(type);
const AVATAR_IMAGE: TypeTest = (type) =>
  (LEARNER_AVATAR_MIME_TYPES as readonly string[]).includes(type);
/** What members share in a community (S24): images, video and PDFs. */
const COMMUNITY_MEDIA: TypeTest = (type) =>
  /^(?:image|video)\/[a-z0-9.+-]+$/.test(type) || type === "application/pdf";
/** What course and product content may show to everyone. */
const PUBLIC_CONTENT: TypeTest = (type) =>
  WEB_IMAGE(type) ||
  /^(?:video|audio)\/[a-z0-9.+-]+$/.test(type) ||
  type === "application/pdf";
const ANY_FILE: TypeTest = () => true;

type PurposeRule = {
  public: TypeTest;
  private: TypeTest;
  maxBytes?: number;
  /**
   * SVG is a document that can hold scripts, so it is never public, except
   * for school logos: onboarding offers SVG and schools use it. Remove this
   * flag (and SVG from the wizard's `LOGO_TYPES`) to stop accepting it.
   */
  allowSvg?: true;
};

const only = (types: TypeTest): PurposeRule => ({ public: types, private: types });
/** Any file behind access checks; only displayable media for everyone. */
const CONTENT: PurposeRule = { public: PUBLIC_CONTENT, private: ANY_FILE };

const PURPOSE_RULES: Record<MediaResourceType, PurposeRule> = {
  school_branding: {
    ...only(WEB_IMAGE),
    maxBytes: SCHOOL_BRANDING_IMAGE_MAX_BYTES,
    allowSvg: true,
  },
  product_artwork: only(WEB_IMAGE),
  blog_artwork: only(WEB_IMAGE),
  community_artwork: only(WEB_IMAGE),
  website_page: only(WEB_IMAGE),
  certificate_template: only(WEB_IMAGE),
  email_content: only(WEB_IMAGE),
  learner_avatar: { ...only(AVATAR_IMAGE), maxBytes: LEARNER_AVATAR_MAX_BYTES },
  community_content: only(COMMUNITY_MEDIA),
  product_content: CONTENT,
  lesson_media: CONTENT,
  lesson_content: CONTENT,
  downloadable_file: CONTENT,
};

export function mediaTypeAllowed(
  mimeType: string,
  purpose: MediaResourceType,
  accessPolicy: MediaAccessPolicy,
): boolean {
  const type = normalizeMimeType(mimeType);
  const rule = PURPOSE_RULES[purpose];
  if (type === SVG && rule.allowSvg) return true;
  const allowed = rule[accessPolicy];
  // A private file may be anything the purpose takes, a web page included: it
  // is a download, reached only through an expiring link.
  if (allowed !== ANY_FILE && isActiveContentType(type)) return false;
  return allowed(type);
}

/** The purpose's own size limit, below the plan's. */
export function maxBytesForPurpose(purpose: MediaResourceType): number | null {
  return PURPOSE_RULES[purpose].maxBytes ?? null;
}

/** Whether a file already in the library may be marked public. */
export function mayBePublic(mimeType: string): boolean {
  return PUBLIC_CONTENT(normalizeMimeType(mimeType)) && !isActiveContentType(mimeType);
}

/**
 * Whether saving this upload needs its first bytes: always, unless the
 * purpose takes any private file and the type claims nothing to check.
 */
export function needsContentCheck(
  mimeType: string,
  purpose: MediaResourceType,
  accessPolicy: MediaAccessPolicy,
): boolean {
  const type = normalizeMimeType(mimeType);
  return (
    PURPOSE_RULES[purpose][accessPolicy] !== ANY_FILE ||
    WEB_IMAGE(type) ||
    type === "application/pdf"
  );
}

function ascii(head: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...head.subarray(start, end));
}

function startsWith(head: Uint8Array, bytes: readonly number[], offset = 0): boolean {
  return (
    head.length >= offset + bytes.length &&
    bytes.every((byte, index) => head[offset + index] === byte)
  );
}

/** The image type the bytes show, or null. */
export function detectImageType(head: Uint8Array): string | null {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  if (startsWith(head, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (/^GIF8[79]a$/.test(ascii(head, 0, 6))) return "image/gif";
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") return "image/webp";
  if (ascii(head, 4, 8) === "ftyp") {
    const brand = ascii(head, 8, 12);
    if (brand === "avif" || brand === "avis") return "image/avif";
    if (/^(?:hei[cmsx]|hev[cmsx])$/.test(brand)) return "image/heic";
    if (brand === "mif1" || brand === "msf1") {
      // The generic brand: AVIF names itself among the compatible brands.
      return ascii(head, 16, 64).includes("avif") ? "image/avif" : "image/heif";
    }
  }
  // "BM", the file size, then four reserved zero bytes.
  if (ascii(head, 0, 2) === "BM" && startsWith(head, [0, 0, 0, 0], 6)) {
    return "image/bmp";
  }
  if (
    startsWith(head, [0x49, 0x49, 0x2a, 0x00]) ||
    startsWith(head, [0x4d, 0x4d, 0x00, 0x2a])
  ) {
    return "image/tiff";
  }
  return null;
}

/** Whether the bytes start like a video or audio file. One container holds
 * either, so this doesn't tell them apart. */
function isAudioOrVideo(head: Uint8Array): boolean {
  if (detectImageType(head)) return false;
  // MP4, MOV, M4A and 3GP: a box size, then the name of the first box.
  if (/^(?:ftyp|moov|mdat|wide|free|skip|pnot)$/.test(ascii(head, 4, 8))) return true;
  // WebM and Matroska.
  if (startsWith(head, [0x1a, 0x45, 0xdf, 0xa3])) return true;
  if (/^(?:OggS|fLaC|caff|MThd)$/.test(ascii(head, 0, 4))) return true;
  if (/^(?:ID3|FLV)$/.test(ascii(head, 0, 3))) return true;
  if (ascii(head, 0, 5) === "#!AMR") return true;
  if (/^(?:RIFF|RF64)$/.test(ascii(head, 0, 4))) {
    return /^(?:WAVE|AVI )$/.test(ascii(head, 8, 12));
  }
  if (ascii(head, 0, 4) === "FORM") return /^AIF[FC]$/.test(ascii(head, 8, 12));
  // Windows Media.
  if (startsWith(head, [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11])) return true;
  // MPEG program and elementary streams.
  if (startsWith(head, [0, 0, 1, 0xba]) || startsWith(head, [0, 0, 1, 0xb3])) return true;
  // MPEG transport streams: a sync byte at every packet.
  if ([0, 4].some((at) => head[at] === 0x47 && head[at + 188 + at] === 0x47)) return true;
  // MP3 and AAC without a tag: a frame's sync bits and a valid MPEG version.
  return head[0] === 0xff && (head[1]! & 0xe0) === 0xe0 && (head[1]! & 0x18) !== 0x08;
}

function isSvg(head: Uint8Array): boolean {
  const text = new TextDecoder().decode(head).replace(/^\ufeff/, "").trimStart();
  return text.startsWith("<") && /<svg[\s>]/i.test(text);
}

/**
 * Whether the file's first bytes are what its type says. An image may be any
 * type the purpose takes, since files are often saved under the wrong image
 * extension; a type without a known signature fails.
 */
export function contentMatchesType(
  head: Uint8Array,
  mimeType: string,
  purpose: MediaResourceType,
  accessPolicy: MediaAccessPolicy,
): boolean {
  const type = normalizeMimeType(mimeType);
  if (type === SVG) return isSvg(head);
  if (type.startsWith("image/")) {
    const detected = detectImageType(head);
    return detected !== null && mediaTypeAllowed(detected, purpose, accessPolicy);
  }
  if (type === "application/pdf") {
    // Readers accept a PDF header anywhere in the first kilobyte.
    return ascii(head, 0, 1024).includes("%PDF-");
  }
  return isAudioOrVideo(head);
}
