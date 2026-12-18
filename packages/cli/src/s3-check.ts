import { randomUUID } from "node:crypto";
import { AwsClient } from "aws4fetch";
import { ConfigError, type MediaChoice } from "./config.ts";

type S3Media = Extract<MediaChoice, { kind: "s3" }>;

export interface S3CheckResult {
  /** The provider refuses object tags; MediaLit must not send them. */
  disableTagging: boolean;
  warnings: string[];
}

/**
 * Tries what MediaLit will do with the buckets, with a small test object:
 * upload (with a tag, as MediaLit sends one), a signed download from the
 * private bucket, an anonymous download through the public URL, and delete.
 * Throws a ConfigError that says what to fix.
 */
export async function checkS3(
  media: S3Media,
  fetchImpl: typeof fetch = fetch,
): Promise<S3CheckResult> {
  const aws = new AwsClient({
    accessKeyId: media.accessKey,
    secretAccessKey: media.secretKey,
    region: media.region,
    service: "s3",
  });
  const signed = (url: string, init: RequestInit) =>
    aws.sign(url, init).then((request) => fetchImpl(request));
  const key = `courselit-install-check/${randomUUID()}.txt`;
  const body = `Written by courselit install to check the bucket. Safe to delete.`;
  const privateUrl = objectUrl(media, media.privateBucket, key);
  const publicUrl = objectUrl(media, media.publicBucket, key);
  const warnings: string[] = [];

  // 1. Upload, tagged as MediaLit does.
  let disableTagging = false;
  let put = await send(() =>
    signed(privateUrl, {
      method: "PUT",
      body,
      headers: { "x-amz-tagging": "courselit=install-check" },
    }),
  );
  if (!put.ok && refusesTags(put)) {
    disableTagging = true;
    put = await send(() => signed(privateUrl, { method: "PUT", body }));
  }
  if (!put.ok)
    throw problem(`upload to the private bucket "${media.privateBucket}"`, put);

  // Test files are deleted whatever happens; a failure to delete is reported
  // only when nothing failed before it.
  const uploaded = [
    { url: privateUrl, where: `private bucket "${media.privateBucket}"` },
  ];
  let failure: unknown;
  try {
    // 2. A signed download, as MediaLit gives browsers for private files.
    const presigned = await aws.sign(privateUrl, {
      method: "GET",
      aws: { signQuery: true },
    });
    const download = await send(() => fetchImpl(presigned.url));
    if (!download.ok || download.text !== body) {
      throw problem(
        `download from the private bucket "${media.privateBucket}" with a signed URL`,
        download,
      );
    }

    // Private files must need a signature.
    const anonymous = await send(() => fetchImpl(privateUrl));
    if (anonymous.ok) {
      warnings.push(
        `Anyone can download files from the private bucket "${media.privateBucket}" without a signed URL. Make it private in your provider's settings.`,
      );
    }

    // 3. The public bucket, read through the public URL.
    const putPublic = await send(() =>
      signed(publicUrl, {
        method: "PUT",
        body,
        ...(disableTagging
          ? {}
          : { headers: { "x-amz-tagging": "courselit=install-check" } }),
      }),
    );
    if (!putPublic.ok) {
      throw problem(`upload to the public bucket "${media.publicBucket}"`, putPublic);
    }
    uploaded.push({ url: publicUrl, where: `public bucket "${media.publicBucket}"` });
    const viaPublicUrl = `${media.publicUrl.replace(/\/$/, "")}/${encodeKey(key)}`;
    const read = await send(() => fetchImpl(viaPublicUrl));
    if (!read.ok || read.text !== body) {
      throw new ConfigError(
        `Couldn't download a test file from ${viaPublicUrl} (${describe(read)}). The public URL must serve the public bucket "${media.publicBucket}" to anyone: allow public reads on the bucket, or point the URL at a CDN in front of it.`,
      );
    }
  } catch (error) {
    failure = error;
  }

  for (const { url, where } of uploaded) {
    const deleted = await send(() => signed(url, { method: "DELETE" }));
    if (!deleted.ok && !failure) {
      failure = new ConfigError(
        `The S3 check couldn't delete its test file from the ${where} (${describe(deleted)}). MediaLit deletes files, so the access key needs that permission.`,
      );
    }
  }
  if (failure) throw failure;
  return { disableTagging, warnings };
}

/** Path-style URLs, as MediaLit uses for providers other than AWS. */
export function objectUrl(media: S3Media, bucket: string, key: string): string {
  const endpoint = media.endpoint.replace(/\/$/, "");
  if (new URL(endpoint).hostname.endsWith("amazonaws.com")) {
    return `https://${bucket}.s3.${media.region}.amazonaws.com/${encodeKey(key)}`;
  }
  return `${endpoint}/${bucket}/${encodeKey(key)}`;
}

const encodeKey = (key: string) => key.split("/").map(encodeURIComponent).join("/");

interface Sent {
  ok: boolean;
  status: number;
  text: string;
  error?: string;
}

async function send(request: () => Promise<Response>): Promise<Sent> {
  try {
    const response = await request();
    return { ok: response.ok, status: response.status, text: await response.text() };
  } catch (error) {
    const cause = (error as { cause?: { message?: string } }).cause?.message;
    return { ok: false, status: 0, text: "", error: cause ?? String(error) };
  }
}

/** The code and message in an S3 error response. */
export function s3Error(text: string): { code?: string; message?: string } {
  return {
    code: /<Code>([^<]*)<\/Code>/.exec(text)?.[1],
    message: /<Message>([^<]*)<\/Message>/.exec(text)?.[1],
  };
}

function refusesTags(sent: Sent): boolean {
  const { code, message } = s3Error(sent.text);
  return (
    sent.status === 501 ||
    code === "NotImplemented" ||
    /tag/i.test(`${code ?? ""} ${message ?? ""}`)
  );
}

function describe(sent: Sent): string {
  if (sent.status === 0) return sent.error ?? "no answer";
  const { code, message } = s3Error(sent.text);
  return [String(sent.status), code, message].filter(Boolean).join(" ");
}

function problem(action: string, sent: Sent): ConfigError {
  const { code } = s3Error(sent.text);
  const hint =
    sent.status === 0
      ? "Check the endpoint URL."
      : code === "NoSuchBucket"
        ? "Create the bucket, or fix its name."
        : code === "InvalidAccessKeyId" || code === "SignatureDoesNotMatch"
          ? "Check the access key and secret key."
          : code === "AuthorizationHeaderMalformed" || code === "PermanentRedirect"
            ? "Check the region."
            : sent.status === 403
              ? "Give the access key permission to read, write and delete objects in both buckets."
              : "";
  return new ConfigError(
    `The S3 check couldn't ${action} (${describe(sent)}). ${hint}`.trim(),
  );
}
