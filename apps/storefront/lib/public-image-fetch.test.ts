import { describe, expect, it } from "bun:test";
import {
  createImageCache,
  fetchPublicImage,
  isPublicAddress,
  isPublicHttpsUrl,
} from "./public-image-fetch";

const PNG = new Set(["image/png"]);
const publicDns = async () => ["93.184.215.14"];

function image(body: string | Uint8Array, init: ResponseInit = {}) {
  return new Response(body, {
    status: 200,
    ...init,
    headers: { "content-type": "image/png", ...(init.headers ?? {}) },
  });
}

describe("public addresses", () => {
  it("refuses private, loopback, link-local and reserved addresses", () => {
    for (const address of [
      "10.1.2.3",
      "127.0.0.1",
      "169.254.169.254",
      "172.20.0.1",
      "192.168.1.1",
      "100.100.1.1",
      "0.0.0.0",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:10.0.0.1",
      "::ffff:a9fe:a9fe",
      "not-an-ip",
    ]) {
      expect(isPublicAddress(address)).toBe(false);
    }
    expect(isPublicAddress("93.184.215.14")).toBe(true);
    expect(isPublicAddress("2606:4700::1111")).toBe(true);
  });

  it("only allows https on the default port to hosts that resolve publicly", async () => {
    expect(await isPublicHttpsUrl("https://cdn.example.com/a.png", publicDns)).toBe(
      true,
    );
    expect(await isPublicHttpsUrl("http://cdn.example.com/a.png", publicDns)).toBe(
      false,
    );
    expect(
      await isPublicHttpsUrl("https://cdn.example.com:8443/a.png", publicDns),
    ).toBe(false);
    expect(await isPublicHttpsUrl("https://169.254.169.254/latest", publicDns)).toBe(
      false,
    );
    expect(await isPublicHttpsUrl("https://[::1]/a.png", publicDns)).toBe(false);
    expect(await isPublicHttpsUrl("https://localhost/a.png", publicDns)).toBe(false);
    expect(
      await isPublicHttpsUrl("https://internal.example.com/a.png", async () => [
        "93.184.215.14",
        "10.0.0.5",
      ]),
    ).toBe(false);
  });
});

describe("image cache", () => {
  const entry = (size: number) => ({ type: "image/png", bytes: Buffer.alloc(size) });

  it("stays within its size, dropping the least recently used", () => {
    const cache = createImageCache(100);
    cache.set("a", entry(40));
    cache.set("b", entry(40));
    expect(cache.get("a")).not.toBeNull();
    cache.set("c", entry(40));
    expect(cache.get("b")).toBeNull();
    expect(cache.get("a")).not.toBeNull();
    cache.set("d", entry(200));
    expect(cache.get("d")).toBeNull();
  });

  it("forgets images after a while", () => {
    const cache = createImageCache(100, -1);
    cache.set("a", entry(40));
    expect(cache.get("a")).toBeNull();
  });
});

describe("fetching a public image", () => {
  it("does not fetch a host that resolves to a private address", async () => {
    let called = false;
    const fetcher = (async () => {
      called = true;
      return image("x");
    }) as unknown as typeof fetch;
    const result = await fetchPublicImage("https://evil.example.com/logo.png", {
      types: PNG,
      maxBytes: 100,
      fetcher,
      lookup: async () => ["127.0.0.1"],
    });
    expect(result).toBeNull();
    expect(called).toBe(false);
  });

  it("follows redirects to public hosts and refuses ones to private hosts", async () => {
    const lookup = async (host: string) =>
      host === "metadata.example.com" ? ["169.254.169.254"] : ["93.184.215.14"];
    const seen: string[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      expect(init.redirect).toBe("manual");
      expect(init.cache).toBe("no-store");
      seen.push(url);
      if (url.endsWith("/to-public")) {
        return new Response(null, { status: 302, headers: { location: "/final.png" } });
      }
      if (url.endsWith("/to-private")) {
        return new Response(null, {
          status: 301,
          headers: { location: "https://metadata.example.com/latest" },
        });
      }
      return image("png");
    }) as unknown as typeof fetch;

    const ok = await fetchPublicImage("https://cdn.example.com/to-public", {
      types: PNG,
      maxBytes: 100,
      fetcher,
      lookup,
    });
    expect(ok?.bytes.toString()).toBe("png");
    expect(seen).toEqual([
      "https://cdn.example.com/to-public",
      "https://cdn.example.com/final.png",
    ]);

    seen.length = 0;
    const blocked = await fetchPublicImage("https://cdn.example.com/to-private", {
      types: PNG,
      maxBytes: 100,
      fetcher,
      lookup,
    });
    expect(blocked).toBeNull();
    expect(seen).toEqual(["https://cdn.example.com/to-private"]);
  });

  it("gives up after too many redirects", async () => {
    let hops = 0;
    const fetcher = (async () => {
      hops += 1;
      return new Response(null, { status: 302, headers: { location: `/r${hops}` } });
    }) as unknown as typeof fetch;
    const result = await fetchPublicImage("https://cdn.example.com/r", {
      types: PNG,
      maxBytes: 100,
      maxRedirects: 3,
      fetcher,
      lookup: publicDns,
    });
    expect(result).toBeNull();
    expect(hops).toBe(4);
  });

  it("stops reading a body once it passes the size cap", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(64));
      },
    });
    const fetcher = (async () =>
      image(endless as unknown as Uint8Array)) as unknown as typeof fetch;
    const result = await fetchPublicImage("https://cdn.example.com/huge.png", {
      types: PNG,
      maxBytes: 200,
      fetcher,
      lookup: publicDns,
    });
    expect(result).toBeNull();
    expect(pulled).toBeLessThan(10);
  });

  it("refuses a body that declares a length over the cap, and other types", async () => {
    const declared = (async () =>
      image("small", {
        headers: { "content-length": "5000" },
      })) as unknown as typeof fetch;
    expect(
      await fetchPublicImage("https://cdn.example.com/a.png", {
        types: PNG,
        maxBytes: 100,
        fetcher: declared,
        lookup: publicDns,
      }),
    ).toBeNull();
    const webp = (async () =>
      image("w", {
        headers: { "content-type": "image/webp" },
      })) as unknown as typeof fetch;
    expect(
      await fetchPublicImage("https://cdn.example.com/a.webp", {
        types: PNG,
        maxBytes: 100,
        fetcher: webp,
        lookup: publicDns,
      }),
    ).toBeNull();
  });
});
