import { describe, expect, it } from "bun:test";
import { MEDIA_RESOURCE_TYPES } from "./media.js";
import {
  contentMatchesType,
  detectImageType,
  mayBePublic,
  mediaTypeAllowed,
} from "./media-types.js";
import { signMediaUploadToken, verifyMediaUploadToken } from "./media-upload-token.js";

const bytes = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));

const ACTIVE = [
  "text/html",
  "TEXT/HTML; charset=utf-8",
  "application/xhtml+xml",
  "application/xml",
  "text/xml",
  "application/javascript",
  "text/javascript",
  "application/x-javascript",
];
const ARTWORK = [
  "school_branding",
  "product_artwork",
  "blog_artwork",
  "community_artwork",
] as const;

describe("which files a purpose takes", () => {
  it("never takes a page or a script as a public file", () => {
    for (const purpose of MEDIA_RESOURCE_TYPES) {
      for (const type of ACTIVE) {
        expect(mediaTypeAllowed(type, purpose, "public")).toBe(false);
      }
    }
    expect(ACTIVE.some(mayBePublic)).toBe(false);
    expect(mayBePublic("image/svg+xml")).toBe(false);
    expect(mayBePublic("image/png")).toBe(true);
  });

  it("takes only raster images as artwork, whatever the access", () => {
    for (const purpose of ARTWORK) {
      for (const access of ["public", "private"] as const) {
        for (const type of ["image/png", "image/jpeg", "image/webp", "image/gif"]) {
          expect(mediaTypeAllowed(type, purpose, access)).toBe(true);
        }
        for (const type of [...ACTIVE, "application/pdf", "video/mp4", "text/plain"]) {
          expect(mediaTypeAllowed(type, purpose, access)).toBe(false);
        }
      }
    }
  });

  it("takes SVG in public only as a school logo", () => {
    expect(
      MEDIA_RESOURCE_TYPES.filter((purpose) =>
        mediaTypeAllowed("image/svg+xml", purpose, "public"),
      ),
    ).toEqual(["school_branding"]);
  });

  it("keeps the files the other purposes need", () => {
    for (const type of [
      "application/zip",
      "application/octet-stream",
      "text/csv",
      "text/html",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ]) {
      for (const purpose of [
        "downloadable_file",
        "lesson_media",
        "lesson_content",
        "product_content",
      ] as const) {
        expect(mediaTypeAllowed(type, purpose, "private")).toBe(true);
        expect(mediaTypeAllowed(type, purpose, "public")).toBe(false);
      }
    }
    for (const type of ["image/heic", "video/mp4", "application/pdf"]) {
      expect(mediaTypeAllowed(type, "community_content", "private")).toBe(true);
    }
    // Posts and comments can't show audio, so it isn't uploaded for them either.
    for (const type of [
      "application/zip",
      "image/svg+xml",
      "application/x-msdownload",
      "audio/mpeg",
    ]) {
      expect(mediaTypeAllowed(type, "community_content", "private")).toBe(false);
    }
    expect(mediaTypeAllowed("image/gif", "learner_avatar", "public")).toBe(false);
  });
});

describe("whether a file is what its type says", () => {
  const samples: [string, string][] = [
    ["image/png", "\x89PNG\r\n\x1a\n\0\0\0\rIHDR"],
    ["image/jpeg", "\xff\xd8\xff\xe0\0\x10JFIF"],
    ["image/webp", "RIFF\x24\0\0\0WEBPVP8 "],
    ["image/gif", "GIF89a"],
    ["image/avif", "\0\0\0\x20ftypavif\0\0\0\0avifmif1"],
    ["image/avif", "\0\0\0\x20ftypmif1\0\0\0\0mif1avif"],
    ["image/heic", "\0\0\0\x18ftypheic\0\0\0\0mif1heic"],
    ["image/bmp", "BM\x36\0\0\0\0\0\0\0"],
    ["image/tiff", "II*\0"],
  ];

  it("recognizes real images by their bytes", () => {
    for (const [type, head] of samples) {
      expect(detectImageType(bytes(head))).toBe(type);
    }
    for (const text of ["", "hello", "<!doctype html>", "BMW sold cars", "RIFFxxxxWAVE"]) {
      expect(detectImageType(bytes(text))).toBeNull();
    }
  });

  const matches = (type: string, head: string) =>
    contentMatchesType(bytes(head), type, "community_content", "private");

  it("refuses text and pages under another type", () => {
    for (const type of ["image/png", "video/mp4", "audio/mpeg", "application/pdf"]) {
      for (const text of ["", "just text", "<html><body>Sign in</body></html>", "MZ\x90\0"]) {
        expect(matches(type, text)).toBe(false);
      }
    }
  });

  it("accepts the common video, audio and PDF files", () => {
    for (const [type, head] of [
      ["video/mp4", "\0\0\0\x20ftypisom"],
      ["video/quicktime", "\0\0\0\x08wide\0\0\0\0mdat"],
      ["video/webm", "\x1a\x45\xdf\xa3"],
      ["video/x-msvideo", "RIFF\0\0\0\0AVI "],
      ["video/mp2t", `G${"\0".repeat(187)}G`],
      ["audio/mpeg", "ID3\x04"],
      ["audio/mpeg", "\xff\xfb\x90\x64"],
      ["audio/aac", "\xff\xf1\x50\x80"],
      ["audio/wav", "RIFF\0\0\0\0WAVE"],
      ["audio/ogg", "OggS"],
      ["audio/flac", "fLaC"],
      ["audio/x-m4a", "\0\0\0\x1cftypM4A "],
      ["application/pdf", "%PDF-1.7"],
      ["application/pdf", "\n%PDF-1.4"],
    ] as const) {
      expect([type, matches(type, head)]).toEqual([type, true]);
    }
  });

  it("takes an image saved under another image type, if the purpose takes that one", () => {
    const webp = bytes(samples[2]![1]);
    const gif = bytes(samples[3]![1]);
    expect(contentMatchesType(webp, "image/jpeg", "product_artwork", "public")).toBe(true);
    expect(contentMatchesType(gif, "image/png", "learner_avatar", "public")).toBe(false);
  });

  it("checks that a logo declared as SVG is one", () => {
    const logo = (text: string) =>
      contentMatchesType(bytes(text), "image/svg+xml", "school_branding", "public");
    expect(logo('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>')).toBe(
      true,
    );
    expect(logo("<!doctype html><p>Sign in</p>")).toBe(false);
  });
});

describe("the upload authorization token", () => {
  const now = new Date("2026-03-01T00:00:00.000Z");
  const grant = { purpose: "product_artwork", accessPolicy: "public" } as const;

  it("gives back what was authorized, for that school and a day", () => {
    const token = signMediaUploadToken("school_a", grant, now);
    expect(verifyMediaUploadToken(token, "school_a", now)).toEqual(grant);
    expect(verifyMediaUploadToken(token, "school_b", now)).toBeNull();
    expect(
      verifyMediaUploadToken(token, "school_a", new Date(now.getTime() + 25 * 3_600_000)),
    ).toBeNull();
  });

  it("refuses a changed token", () => {
    const token = signMediaUploadToken("school_a", grant, now);
    for (const changed of [
      token.replace("product_artwork", "downloadable_file"),
      token.replace("public", "private"),
      token.slice(0, -1),
      "",
      "nothing",
    ]) {
      expect(verifyMediaUploadToken(changed, "school_a", now)).toBeNull();
    }
  });
});
