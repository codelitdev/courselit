import { describe, expect, it } from "bun:test";
import { COURSELIT_SYSTEM_THEMES } from "@courselit/page-blocks/theme";
import type { PublicSettings } from "./courselit-public";
import {
  appleTouchIconPath,
  buildWebAppManifest,
  isPwaIconVariant,
  loadDrawableLogo,
  pwaColors,
  pwaShortName,
  schoolInitial,
} from "./pwa";

const base: PublicSettings = {
  title: "Anita's Yoga School",
  subtitle: "Breathe in",
  logo: { url: "https://cdn.example.com/logo.png" },
  themeId: null,
  theme: null,
  codeSnippets: [],
  locale: "de",
};
const labels = { dashboard: "Dashboard", notifications: "Notifications" };

function response(body: string | Uint8Array<ArrayBuffer>, type: string, status = 200) {
  return new Response(body, { status, headers: { "content-type": type } });
}
/** The start of a PNG file of the given size. */
function png(side = 256) {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32BE(side, 16);
  bytes.writeUInt32BE(side, 20);
  return bytes;
}
/** cdn.example.com resolves to a public address in these tests. */
const publicDns = async () => ["93.184.215.14"];

describe("school app manifest", () => {
  it("names, colors and opens the app on the learner dashboard", () => {
    const manifest = buildWebAppManifest(
      {
        ...base,
        theme: { colors: { light: { background: "#101010", primary: "#ff0000" } } },
      },
      labels,
    );
    expect(manifest).toMatchObject({
      id: "/",
      name: "Anita's Yoga School",
      short_name: "Anita's",
      description: "Breathe in",
      start_url: "/dashboard?source=pwa",
      scope: "/",
      display: "standalone",
      background_color: "#101010",
      theme_color: "#101010",
      lang: "de",
    });
    expect(manifest.icons.map((icon) => [icon.sizes, icon.purpose])).toEqual([
      ["192x192", "any"],
      ["512x512", "any"],
      ["512x512", "maskable"],
    ]);
    expect(manifest.shortcuts.map((shortcut) => shortcut.url)).toEqual([
      "/dashboard",
      "/dashboard/notifications",
    ]);
  });

  it("falls back to CourseLit's branding and the Classic colors", () => {
    const manifest = buildWebAppManifest(null, labels);
    expect(manifest.name).toBe("CourseLit");
    expect(manifest.background_color).toBe("#f9f6f2");
    expect(manifest).not.toHaveProperty("description");
  });

  it("uses the colors of the active built-in theme", () => {
    for (const { id, theme } of COURSELIT_SYSTEM_THEMES) {
      const { background, primary } = theme.colors.light;
      expect(pwaColors({ themeId: id, theme: null })).toEqual({ background, primary });
    }
    expect(
      buildWebAppManifest({ ...base, themeId: "neobrutalism" }, labels),
    ).toMatchObject({ background_color: "#f3fff9", theme_color: "#f3fff9" });
  });

  it("prefers a customized theme's colors, and Classic for an unknown theme", () => {
    expect(
      pwaColors({
        themeId: "neobrutalism",
        theme: { colors: { light: { background: "#101010" } } },
      }),
    ).toEqual({ background: "#101010", primary: "#ffe600" });
    expect(pwaColors({ themeId: "thm_gone", theme: null })).toEqual({
      background: "#f9f6f2",
      primary: "#c65b4c",
    });
  });

  it("ignores theme colors that are not hex", () => {
    expect(
      pwaColors({
        themeId: null,
        theme: { colors: { light: { background: "red;}", primary: 4 } } },
      }),
    ).toEqual({ background: "#f9f6f2", primary: "#c65b4c" });
  });

  it("changes icon URLs when the logo changes", () => {
    const other = { ...base, logo: { url: "https://cdn.example.com/new.png" } };
    expect(appleTouchIconPath(base)).toStartWith("/pwa-icon/apple-touch?v=");
    expect(appleTouchIconPath(base)).not.toBe(appleTouchIconPath(other));
  });

  it("shortens long names for the home screen", () => {
    expect(pwaShortName("Short")).toBe("Short");
    expect(pwaShortName("Supercalifragilistic School")).toBe("Supercalifr…");
    expect(schoolInitial(" école")).toBe("É");
    expect(isPwaIconVariant("192")).toBe(true);
    expect(isPwaIconVariant("constructor")).toBe(false);
  });
});

describe("drawable logo", () => {
  it("embeds PNG, JPEG and SVG logos", async () => {
    const logo = await loadDrawableLogo(
      base,
      (async () => response(png(), "image/png")) as unknown as typeof fetch,
      publicDns,
    );
    expect(logo).toBe(
      `data:image/png;base64,${png().toString("base64")}`,
    );
  });

  it("tries the thumbnail when the original can't be drawn, then gives up", async () => {
    const settings = {
      ...base,
      logo: {
        url: "https://cdn.example.com/logo.webp",
        thumbnailUrl: "https://cdn.example.com/thumb.png",
      },
    };
    const seen: string[] = [];
    const fetcher = (async (url: string) => {
      seen.push(url);
      return url.endsWith(".webp")
        ? response("webp", "image/webp")
        : response(png(), "image/png");
    }) as unknown as typeof fetch;
    expect(await loadDrawableLogo(settings, fetcher, publicDns)).toStartWith(
      "data:image/png;base64,",
    );
    expect(seen).toEqual([
      "https://cdn.example.com/logo.webp",
      "https://cdn.example.com/thumb.png",
    ]);

    const failing = (async () =>
      response("", "image/png", 500)) as unknown as typeof fetch;
    expect(await loadDrawableLogo(settings, failing, publicDns)).toBeNull();
  });

  it("skips a logo that is too large to draw", async () => {
    const fetcher = (async () =>
      response(png(20_000), "image/png")) as unknown as typeof fetch;
    expect(await loadDrawableLogo(base, fetcher, publicDns)).toBeNull();
  });

  it("draws the CourseLit mark for schools without a logo", async () => {
    const logo = await loadDrawableLogo({ logo: null });
    expect(logo).toStartWith("data:image/svg+xml;base64,");
  });
});
