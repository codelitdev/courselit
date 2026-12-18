import { describe, expect, test } from "bun:test";
import type { MediaChoice } from "../src/config.ts";
import { checkS3, objectUrl, s3Error } from "../src/s3-check.ts";
import { MEDIA } from "./fixtures.ts";

const media = MEDIA.s3 as Extract<MediaChoice, { kind: "s3" }>;
const ENDPOINT = "https://account.r2.example.net";
const CDN = "https://cdn.example.net";

const xmlError = (code: string, message = "") =>
  `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`;

interface FakeS3 {
  refuseTags?: boolean;
  /** An answer for every signed request, as with a wrong key. */
  denySigned?: { status: number; code: string };
  privateIsPublic?: boolean;
  cdnServesPublic?: boolean;
  denyDelete?: boolean;
}

/** An S3 service that keeps objects in memory, plus a CDN for the public bucket. */
function fakeS3(options: FakeS3 = {}) {
  const objects = new Map<string, string>();
  const log: string[] = [];
  const fetchImpl = (async (input: Request | string) => {
    const request = typeof input === "string" ? new Request(input) : input;
    const url = new URL(request.url);
    const signed =
      request.headers.has("authorization") || url.searchParams.has("X-Amz-Signature");
    log.push(
      `${request.method} ${url.origin}${url.pathname}${signed ? " signed" : ""}`,
    );
    if (url.origin === CDN) {
      const body =
        options.cdnServesPublic === false
          ? undefined
          : objects.get(`/school-public${url.pathname}`);
      return body === undefined
        ? new Response("not found", { status: 404 })
        : new Response(body);
    }
    if (signed && options.denySigned) {
      return new Response(xmlError(options.denySigned.code), {
        status: options.denySigned.status,
      });
    }
    switch (request.method) {
      case "PUT":
        if (options.refuseTags && request.headers.has("x-amz-tagging")) {
          return new Response(xmlError("NotImplemented", "Tagging is not supported"), {
            status: 501,
          });
        }
        objects.set(url.pathname, await request.text());
        return new Response("");
      case "GET": {
        if (!signed && !options.privateIsPublic) {
          return new Response(xmlError("AccessDenied"), { status: 403 });
        }
        const body = objects.get(url.pathname);
        return body === undefined
          ? new Response(xmlError("NoSuchKey"), { status: 404 })
          : new Response(body);
      }
      case "DELETE":
        if (options.denyDelete) {
          return new Response(xmlError("AccessDenied"), { status: 403 });
        }
        objects.delete(url.pathname);
        return new Response(null, { status: 204 });
      default:
        return new Response("", { status: 405 });
    }
  }) as typeof fetch;
  return { fetchImpl, objects, log };
}

describe("checkS3", () => {
  test("passes with working buckets and leaves no test files", async () => {
    const s3 = fakeS3();
    expect(await checkS3(media, s3.fetchImpl)).toEqual({
      disableTagging: false,
      warnings: [],
    });
    expect(s3.objects.size).toBe(0);
    expect(s3.log.filter((line) => line.startsWith("DELETE"))).toHaveLength(2);
  });

  test("turns tagging off when the provider refuses object tags", async () => {
    const s3 = fakeS3({ refuseTags: true });
    const result = await checkS3(media, s3.fetchImpl);
    expect(result.disableTagging).toBe(true);
    expect(s3.objects.size).toBe(0);
  });

  test("warns when anyone can read the private bucket", async () => {
    const result = await checkS3(media, fakeS3({ privateIsPublic: true }).fetchImpl);
    expect(result.warnings).toEqual([
      expect.stringContaining(
        'the private bucket "school-private" without a signed URL',
      ),
    ]);
  });

  test("names the keys when the signature is refused", async () => {
    const s3 = fakeS3({ denySigned: { status: 403, code: "SignatureDoesNotMatch" } });
    await expect(checkS3(media, s3.fetchImpl)).rejects.toThrow(
      'couldn\'t upload to the private bucket "school-private" (403 SignatureDoesNotMatch). Check the access key and secret key.',
    );
  });

  test("asks for the bucket when it doesn't exist", async () => {
    const s3 = fakeS3({ denySigned: { status: 404, code: "NoSuchBucket" } });
    await expect(checkS3(media, s3.fetchImpl)).rejects.toThrow("Create the bucket");
  });

  test("explains a public URL that doesn't serve the public bucket, and cleans up", async () => {
    const s3 = fakeS3({ cdnServesPublic: false });
    await expect(checkS3(media, s3.fetchImpl)).rejects.toThrow(
      `Couldn't download a test file from ${CDN}/courselit-install-check/`,
    );
    expect(s3.objects.size).toBe(0);
  });

  test("reports a delete it isn't allowed when nothing else failed", async () => {
    const s3 = fakeS3({ denyDelete: true });
    await expect(checkS3(media, s3.fetchImpl)).rejects.toThrow("needs that permission");
  });

  test("says to check the endpoint when nothing answers", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("fetch failed", {
        cause: new Error("getaddrinfo ENOTFOUND"),
      });
    }) as unknown as typeof fetch;
    await expect(checkS3(media, fetchImpl)).rejects.toThrow(
      "(getaddrinfo ENOTFOUND). Check the endpoint URL.",
    );
  });
});

describe("objectUrl", () => {
  test("uses path-style URLs except on AWS", () => {
    expect(objectUrl(media, "b", "a b/c.txt")).toBe(`${ENDPOINT}/b/a%20b/c.txt`);
    expect(
      objectUrl(
        {
          ...media,
          endpoint: "https://s3.eu-west-1.amazonaws.com",
          region: "eu-west-1",
        },
        "b",
        "k",
      ),
    ).toBe("https://b.s3.eu-west-1.amazonaws.com/k");
  });
});

test("s3Error reads the code and message", () => {
  expect(s3Error(xmlError("NoSuchBucket", "gone"))).toEqual({
    code: "NoSuchBucket",
    message: "gone",
  });
});
