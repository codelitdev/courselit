/**
 * The largest request body the storefront passes on. The API's own limits are
 * lower (128 KB for JSON, 256 KB for payment webhooks); past this one the
 * body is not even read.
 */
export const MAX_PROXY_BODY_BYTES = 256 * 1024;

/** Reads a request's body, or returns null once it is over `maxBytes`. */
export async function readBodyWithin(
  request: Pick<Request, "headers" | "body">,
  maxBytes: number = MAX_PROXY_BODY_BYTES,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}
