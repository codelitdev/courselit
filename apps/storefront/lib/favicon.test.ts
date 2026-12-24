import { describe, expect, it } from "bun:test";
import { logoFaviconResponse } from "./favicon";

const lookup = async (host: string) => [
  host.startsWith("internal") ? "10.0.0.5" : "93.184.215.14",
];

function serving(type: string, body = "image", status = 200) {
  const requested: string[] = [];
  const fetcher = (async (url: string) => {
    requested.push(url);
    return new Response(body, { status, headers: { "content-type": type } });
  }) as unknown as typeof fetch;
  return { requested, options: { fetcher, lookup } };
}

describe("logoFaviconResponse", () => {
  it("serves the logo with its image type", async () => {
    for (const type of ["image/png", "image/svg+xml", "image/webp", "image/x-icon"]) {
      const { options } = serving(type);
      const response = await logoFaviconResponse(
        "https://cdn.example.com/logo",
        options,
      );
      expect(response?.status).toBe(200);
      expect(response?.headers.get("content-type")).toBe(type);
      expect(await response?.text()).toBe("image");
    }
  });

  it("sends the browser to a logo this server doesn't fetch", async () => {
    for (const url of [
      "http://cdn.example.com/logo.png",
      "https://internal.example.com/logo.png",
      "http://localhost:9000/logo.png",
    ]) {
      const { options, requested } = serving("image/png");
      const response = await logoFaviconResponse(url, options);
      expect(response?.status).toBe(302);
      expect(response?.headers.get("location")).toBe(url);
      expect(requested).toEqual([]);
    }
  });

  it("falls back to the default icon when there is no usable image", async () => {
    const page = serving("text/html").options;
    expect(await logoFaviconResponse("https://cdn.example.com/logo", page)).toBeNull();
    const missing = serving("image/png", "", 404).options;
    expect(
      await logoFaviconResponse("https://cdn.example.com/logo", missing),
    ).toBeNull();
    expect(await logoFaviconResponse("javascript:alert(1)", page)).toBeNull();
    expect(await logoFaviconResponse("/logo.png", page)).toBeNull();
  });
});
