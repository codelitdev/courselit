import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  MEDIA_RESOURCE_TYPES,
  type MediaAccessPolicy,
  type MediaResourceType,
} from "./media.js";

/**
 * Carries what an upload was authorized for (its school, purpose and access)
 * to the request that saves it. The media service names a file only after the
 * upload, so the two requests share no id; the API signs the answer instead
 * of trusting the client to repeat it.
 */
const TOKEN_VERSION = "m1";

/** Longer than the 10 minutes an upload may take to start: a large file can
 * be uploading for hours. */
const TOKEN_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** Used when there is no AUTH_SECRET (tests); servers don't start without. */
const PROCESS_KEY = randomBytes(32).toString("hex");

export type MediaUploadGrant = {
  purpose: MediaResourceType;
  accessPolicy: MediaAccessPolicy;
};

function sign(schoolId: string, payload: string): string {
  const secret = process.env.AUTH_SECRET?.trim() || PROCESS_KEY;
  const key = createHash("sha256").update(`courselit:media-upload:${secret}`).digest();
  return createHmac("sha256", key)
    .update(`${schoolId}:${payload}`, "utf8")
    .digest("base64url");
}

export function signMediaUploadToken(
  schoolId: string,
  grant: MediaUploadGrant,
  now: Date,
): string {
  const expiresAt = now.getTime() + TOKEN_LIFETIME_MS;
  const payload = [TOKEN_VERSION, grant.purpose, grant.accessPolicy, expiresAt].join(".");
  return `${payload}.${sign(schoolId, payload)}`;
}

/** What the upload was authorized for, if this school's token is valid. */
export function verifyMediaUploadToken(
  token: string,
  schoolId: string,
  now: Date,
): MediaUploadGrant | null {
  const at = token.lastIndexOf(".");
  if (at < 0) return null;
  const payload = token.slice(0, at);
  const actual = Buffer.from(token.slice(at + 1));
  const expected = Buffer.from(sign(schoolId, payload));
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }
  const [version, purpose, accessPolicy, expiresAt] = payload.split(".");
  if (version !== TOKEN_VERSION || !(Number(expiresAt) > now.getTime())) return null;
  if (!(MEDIA_RESOURCE_TYPES as readonly string[]).includes(purpose!)) return null;
  if (accessPolicy !== "public" && accessPolicy !== "private") return null;
  return { purpose: purpose as MediaResourceType, accessPolicy };
}
