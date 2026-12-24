import { SCHOOL_BRANDING_IMAGE_MAX_BYTES } from "@courselit/api-contract/school-branding";
import {
  type AddressLookup,
  fetchPublicImage,
  isPublicHttpsUrl,
} from "@/lib/public-image-fetch";

const FAVICON_TYPES = new Set([
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/svg+xml",
]);

/**
 * A school's logo as its favicon, or null when it can't be loaded (then the
 * default icon is used). A logo on an address this server doesn't fetch from,
 * such as one on a self-hoster's own network, is left to the browser.
 */
export async function logoFaviconResponse(
  logoUrl: string,
  options: { fetcher?: typeof fetch; lookup?: AddressLookup } = {},
): Promise<Response | null> {
  let url: URL;
  try {
    url = new URL(logoUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!(await isPublicHttpsUrl(logoUrl, options.lookup))) {
    return new Response(null, {
      status: 302,
      headers: { location: url.toString(), "cache-control": "public, max-age=3600" },
    });
  }
  try {
    const image = await fetchPublicImage(logoUrl, {
      types: FAVICON_TYPES,
      maxBytes: SCHOOL_BRANDING_IMAGE_MAX_BYTES,
      ...options,
    });
    if (!image) return null;
    return new Response(new Uint8Array(image.bytes), {
      status: 200,
      headers: {
        "content-type": image.type,
        "cache-control": "public, max-age=3600",
        "x-content-type-options": "nosniff",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      },
    });
  } catch {
    return null;
  }
}
