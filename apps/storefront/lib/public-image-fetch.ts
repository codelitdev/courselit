import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/**
 * Downloads an image from a URL a school admin chose (such as its logo) on
 * the storefront server, without letting that URL reach anything but the
 * public internet: the API stores any URL as media, so a logo could otherwise
 * point the server at an internal service or the cloud metadata endpoint.
 *
 * Only https on the default port; every address the host resolves to must be
 * public; redirects are followed by hand (a few at most) and each target is
 * checked again; the body is read up to a byte limit and dropped past it.
 */

export type AddressLookup = (hostname: string) => Promise<string[]>;

const defaultLookup: AddressLookup = async (hostname) =>
  (await dnsLookup(hostname, { all: true, verbatim: true })).map(
    (entry) => entry.address,
  );

const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT (also Tailscale)
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) {
  blocked.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["64:ff9b::", 96], // NAT64, can reach private IPv4
  ["64:ff9b:1::", 48], // local NAT64
  ["100::", 64], // discard
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4, can embed private IPv4
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
] as const) {
  blocked.addSubnet(network, prefix, "ipv6");
}

/** Whether an IP address is on the public internet. */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return !blocked.check(address, "ipv4");
  if (version !== 6) return false;
  const lower = address.toLowerCase();
  // IPv4-mapped (::ffff:10.0.0.1) and IPv4-compatible forms carry an IPv4
  // address; judge that one.
  const mapped = /^::(?:ffff:(?:0:)?)?(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped?.[1]) return isPublicAddress(mapped[1]);
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hexMapped?.[1] && hexMapped[2]) {
    const high = Number.parseInt(hexMapped[1], 16);
    const low = Number.parseInt(hexMapped[2], 16);
    return isPublicAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return !blocked.check(address, "ipv6");
}

/** Whether a URL may be fetched: https, default port, public addresses only. */
export async function isPublicHttpsUrl(
  raw: string,
  lookup: AddressLookup = defaultLookup,
): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) {
    return false;
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return isPublicAddress(host);
  if (!host.includes(".") || /\.(local|localhost|internal)$/i.test(host)) return false;
  try {
    const addresses = await lookup(host);
    return addresses.length > 0 && addresses.every(isPublicAddress);
  } catch {
    return false;
  }
}

/** Reads a body up to `maxBytes`; null when it is empty or longer. */
async function readCapped(
  response: Response,
  maxBytes: number,
): Promise<Buffer | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) return null;
  const reader = response.body.getReader();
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
  return total > 0 ? Buffer.concat(chunks) : null;
}

export type PublicImage = { type: string; bytes: Buffer };

type FetchImageOptions = {
  types: ReadonlySet<string>;
  maxBytes: number;
  maxRedirects?: number;
  timeoutMs?: number;
  fetcher?: typeof fetch;
  lookup?: AddressLookup;
};

const CACHE_TTL_MS = 60 * 60 * 1000;

/** Images already read, up to `maxTotalBytes` together; the least recently
 * used make room. Holds only bodies within the reader's limit. */
export function createImageCache(maxTotalBytes: number, ttlMs = CACHE_TTL_MS) {
  const entries = new Map<string, { image: PublicImage; expiresAt: number }>();
  let total = 0;
  const remove = (url: string) => {
    total -= entries.get(url)?.image.bytes.byteLength ?? 0;
    entries.delete(url);
  };
  return {
    get(url: string): PublicImage | null {
      const entry = entries.get(url);
      if (!entry) return null;
      if (entry.expiresAt < Date.now()) {
        remove(url);
        return null;
      }
      entries.delete(url);
      entries.set(url, entry);
      return entry.image;
    },
    set(url: string, image: PublicImage): void {
      remove(url);
      entries.set(url, { image, expiresAt: Date.now() + ttlMs });
      total += image.bytes.byteLength;
      while (total > maxTotalBytes) remove(entries.keys().next().value!);
    },
  };
}

const imageCache = createImageCache(32 * 1024 * 1024);

export async function fetchPublicImage(
  url: string,
  options: FetchImageOptions,
): Promise<PublicImage | null> {
  // A caller with its own fetcher or lookup gets no shared result.
  const shared = !options.fetcher && !options.lookup;
  const cached = shared ? imageCache.get(url) : null;
  const image = cached ?? (await downloadPublicImage(url, options));
  if (!image) return null;
  if (shared && !cached) imageCache.set(url, image);
  return options.types.has(image.type) && image.bytes.byteLength <= options.maxBytes
    ? image
    : null;
}

async function downloadPublicImage(
  url: string,
  options: FetchImageOptions,
): Promise<PublicImage | null> {
  const fetcher = options.fetcher ?? fetch;
  const lookup = options.lookup ?? defaultLookup;
  const signal = AbortSignal.timeout(options.timeoutMs ?? 5000);
  let current = url;
  for (let hop = 0; hop <= (options.maxRedirects ?? 3); hop += 1) {
    if (!(await isPublicHttpsUrl(current, lookup))) return null;
    const response = await fetcher(current, {
      redirect: "manual",
      signal,
      // The framework's cache would read the whole body, past `maxBytes`.
      cache: "no-store",
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location) return null;
      current = new URL(location, current).toString();
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const type =
      response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!options.types.has(type)) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const bytes = await readCapped(response, options.maxBytes);
    return bytes ? { type, bytes } : null;
  }
  return null;
}
