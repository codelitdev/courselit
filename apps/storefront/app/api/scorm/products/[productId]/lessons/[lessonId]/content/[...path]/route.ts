import { mkdir, open, readdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { type ByteRange, parseByteRange } from "@/lib/byte-range";
import { forwardedForHeaders } from "@/lib/forwarded-for";
import { resolveSchoolForRequest } from "@/lib/school-resolution";
import { extractZip } from "@/lib/scorm-extract";

const API_URL = (process.env.API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const LEARNER_SESSION_COOKIE = "courselit.learner.session";
// The API names the cookie `__Host-` when its public URL is https; the
// storefront doesn't know the API's mode, so it accepts either (preferring
// `__Host-`) and forwards it under the name it arrived with.
const SECURE_LEARNER_SESSION_COOKIE = `__Host-${LEARNER_SESSION_COOKIE}`;
const MAX_PACKAGE_BYTES = 300 * 1024 * 1024;
const CACHE_ROOT = process.env.SCORM_CACHE_DIR?.trim() || path.join(os.tmpdir(), "courselit-scorm");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".htm": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".xml": "application/xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".eot": "application/vnd.ms-fontobject",
  ".swf": "application/x-shockwave-flash",
};

function safeRequestedPath(value: string): string | null {
  if (!value || value.includes("\\") || value.startsWith("/") || /^[a-zA-Z]:/.test(value)) {
    return null;
  }
  const segments = value.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    return null;
  }
  return segments.join("/");
}

async function findFileCaseInsensitive(baseDir: string, requestedPath: string) {
  let current = baseDir;
  for (const segment of requestedPath.split("/")) {
    const entries = await readdir(current);
    const match = entries.find((entry) => entry.toLowerCase() === segment.toLowerCase());
    if (!match) return null;
    current = path.join(current, match);
  }
  const info = await stat(current).catch(() => null);
  return info?.isFile() ? { path: current, size: info.size } : null;
}

async function readRange(filePath: string, { start, end }: ByteRange) {
  const file = await open(filePath);
  try {
    const bytes = new Uint8Array(end - start + 1);
    let read = 0;
    while (read < bytes.length) {
      const { bytesRead } = await file.read(bytes, read, bytes.length - read, start + read);
      if (bytesRead === 0) throw new Error("scorm_file_truncated");
      read += bytesRead;
    }
    return bytes;
  } finally {
    await file.close();
  }
}

/** The package can't be read right now; trying again later may work. */
class PackageUnavailableError extends Error {}

/**
 * Unpacks a package the first time it is opened. `packageUrl` is only called
 * then: a fresh link costs a call to the media service, whose request limit is
 * shared by every school, and a package can have hundreds of files.
 */
async function extractPackage(
  mediaId: string,
  packageUrl: () => Promise<string>,
): Promise<void> {
  const packageDir = path.join(CACHE_ROOT, mediaId);
  const marker = path.join(packageDir, ".extracted");
  try {
    await stat(marker);
    return;
  } catch {
    // The package has not been extracted yet.
  }
  await mkdir(CACHE_ROOT, { recursive: true });
  const lock = path.join(CACHE_ROOT, `${mediaId}.lock`);
  try {
    await writeFile(lock, "locked", { flag: "wx" });
  } catch {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      // Read before the marker: the extractor writes that before it unlocks.
      const extracting = await stat(lock).catch(() => null);
      try {
        await stat(marker);
        return;
      } catch {
        // Keep waiting for the extractor, unless it gave up.
        if (!extracting) throw new PackageUnavailableError("scorm_extraction_failed");
      }
    }
    throw new Error("scorm_extraction_timeout");
  }
  try {
    try {
      await stat(marker);
      return;
    } catch {
      // Continue with extraction after acquiring the lock.
    }
    const response = await fetch(await packageUrl(), { redirect: "follow" });
    if (!response.ok) throw new Error("scorm_package_fetch_failed");
    const contentLength = Number(response.headers.get("content-length") ?? 0);
    if (contentLength > MAX_PACKAGE_BYTES) throw new Error("scorm_package_too_large");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_PACKAGE_BYTES) throw new Error("scorm_package_too_large");
    await extractZip(bytes, packageDir);
    await writeFile(marker, new Date().toISOString());
  } finally {
    const { unlink } = await import("node:fs/promises");
    await unlink(lock).catch(() => undefined);
  }
}

/**
 * Checks that the learner can open the lesson and returns its package, or null
 * when they can't. With `stored`, no fresh download link is made.
 */
async function getPackageMedia(
  request: NextRequest,
  schoolId: string,
  productId: string,
  lessonId: string,
  { stored }: { stored: boolean },
) {
  const headers = new Headers(forwardedForHeaders(request.headers));
  const cookieName = request.cookies.get(SECURE_LEARNER_SESSION_COOKIE)?.value
    ? SECURE_LEARNER_SESSION_COOKIE
    : LEARNER_SESSION_COOKIE;
  const learnerSession = request.cookies.get(cookieName)?.value;
  if (learnerSession) {
    headers.set("cookie", `${cookieName}=${learnerSession}`);
  }
  const response = await fetch(
    `${API_URL}/v1/public/${encodeURIComponent(schoolId)}/products/${encodeURIComponent(productId)}/lessons/${encodeURIComponent(lessonId)}/media${stored ? "?stored=true" : ""}`,
    { headers, cache: "no-store" },
  );
  if (response.status === 429 || response.status >= 500) {
    throw new PackageUnavailableError("scorm_media_lookup_failed");
  }
  if (!response.ok) return null;
  return (await response.json()) as {
    id: string;
    url: string;
    fileName: string;
    /** Missing from an API of the previous version, during a deploy. */
    lessonType?: string;
  };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ productId: string; lessonId: string; path: string[] }> },
) {
  const { productId, lessonId, path: pathParts } = await params;
  const requestedPath = safeRequestedPath(pathParts.join("/"));
  if (!requestedPath) {
    return NextResponse.json({ message: "Invalid SCORM path" }, { status: 400 });
  }
  try {
    const school = await resolveSchoolForRequest(request);
    if (school.status === "unavailable") {
      return NextResponse.json({ message: "Unable to load SCORM content" }, { status: 503 });
    }
    if (school.status === "unknown" || school.status === "offline") {
      return NextResponse.json({ message: "SCORM package not found" }, { status: 404 });
    }
    const readMedia = (stored: boolean) =>
      getPackageMedia(request, school.schoolId, productId, lessonId, { stored });
    const media = await readMedia(true);
    if (!media) return NextResponse.json({ message: "SCORM package not found" }, { status: 404 });
    if (media.lessonType !== undefined && media.lessonType !== "scorm") {
      return NextResponse.json({ message: "SCORM package not found" }, { status: 404 });
    }
    await extractPackage(media.id, async () => {
      const fresh = await readMedia(false);
      // The package was replaced, or access ended, since the check above.
      if (fresh?.id !== media.id) throw new PackageUnavailableError("scorm_package_changed");
      return fresh.url;
    });
    const file = await findFileCaseInsensitive(path.join(CACHE_ROOT, media.id), requestedPath);
    if (!file) return NextResponse.json({ message: "File not found in SCORM package" }, { status: 404 });
    const contentType = MIME_TYPES[path.extname(requestedPath).toLowerCase()] ?? "application/octet-stream";
    const headers = {
      "content-type": contentType,
      "cache-control": "private, max-age=3600",
      "content-disposition": "inline",
      "x-content-type-options": "nosniff",
      "accept-ranges": "bytes",
    };
    // Safari only plays video from servers that answer byte ranges. If-Range
    // names a version of the file, and we give out none, so it never matches.
    const range = request.headers.has("if-range")
      ? null
      : parseByteRange(request.headers.get("range"), file.size);
    if (range === "unsatisfiable") {
      return new NextResponse(null, {
        status: 416,
        headers: {
          "accept-ranges": "bytes",
          "cache-control": "no-store",
          "content-range": `bytes */${file.size}`,
        },
      });
    }
    const sent = range ?? { start: 0, end: file.size - 1 };
    return new NextResponse(await readRange(file.path, sent), {
      status: range ? 206 : 200,
      headers: {
        ...headers,
        "content-length": String(sent.end - sent.start + 1),
        ...(range
          ? {
              "content-range": `bytes ${sent.start}-${sent.end}/${file.size}`,
              // Compressing part of a file would break the byte positions.
              "cache-control": "private, max-age=3600, no-transform",
            }
          : {}),
      },
    });
  } catch (error) {
    console.error("SCORM content fetch error", error);
    if (error instanceof PackageUnavailableError) {
      return NextResponse.json({ message: "Unable to load SCORM content" }, { status: 503 });
    }
    return NextResponse.json({ message: "Unable to load SCORM content" }, { status: 502 });
  }
}
