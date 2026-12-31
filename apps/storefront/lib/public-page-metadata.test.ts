import { describe, expect, it } from "bun:test";
import type { PublicSettings } from "./courselit-public";
import {
  fallbackSocialImage,
  metadataForArticle,
  metadataForProductPage,
  metadataForPublicPage,
} from "./public-page-metadata";
import { appleTouchIconPath, pwaIconPath, pwaIconVersion } from "./pwa";

describe("metadataForPublicPage", () => {
  it("formats homepage title as 'title | subtitle' and sets favicon icon", () => {
    const page = {
      pageId: "page-1",
      slug: "",
      name: "Homepage",
      title: null,
      description: null,
      layout: [],
      socialImage: null,
      robotsAllowed: null,
      publishedAt: null,
      updatedAt: null,
    };
    const settings = {
      title: "Anita School",
      subtitle: "Just a school",
      logo: { url: "https://example.com/logo.png" },
      themeId: null,
      theme: null,
      codeSnippets: [],
    };

    const metadata = metadataForPublicPage(page, "Anita School", settings, true);
    expect(metadata.title).toEqual({ absolute: "Anita School | Just a school" });
    expect(metadata.description).toBe("Just a school");
    expect(metadata.icons).toEqual({
      icon: "https://example.com/logo.png",
      shortcut: "https://example.com/logo.png",
      apple: appleTouchIconPath(settings),
    });
    expect(metadata.openGraph?.title).toBe("Anita School | Just a school");
    expect(metadata.openGraph?.description).toBe("Just a school");
    expect(metadata.alternates?.canonical).toBeUndefined();
    expect(metadata.openGraph?.images).toEqual([
      { url: "https://example.com/logo.png" },
    ]);
  });

  it("formats homepage title as 'title' when subtitle is absent", () => {
    const page = {
      pageId: "page-1",
      slug: "",
      name: "Homepage",
      title: null,
      description: null,
      layout: [],
      socialImage: null,
      robotsAllowed: null,
      publishedAt: null,
      updatedAt: null,
    };
    const settings = {
      title: "Anita School",
      subtitle: null,
      logo: null,
      themeId: null,
      theme: null,
      codeSnippets: [],
    };

    const metadata = metadataForPublicPage(page, "Anita School", settings, true);
    expect(metadata.title).toEqual({ absolute: "Anita School" });
    expect(metadata.icons).toEqual({
      icon: "/icon.svg",
      shortcut: "/icon.svg",
      apple: appleTouchIconPath(settings),
    });
    // Sharing apps don't preview SVGs, so the card gets a PNG.
    expect(metadata.openGraph?.images).toEqual([
      { url: pwaIconPath("512", pwaIconVersion(settings)) },
    ]);
  });

  it("shares a PNG instead of an SVG logo, and other logos as they are", () => {
    const withLogo = (logo: Record<string, unknown>) =>
      ({ title: "Anita School", logo }) as unknown as PublicSettings;
    expect(
      fallbackSocialImage(
        withLogo({ url: "https://cdn.example/l", mimeType: "image/svg+xml" }),
      ),
    ).toStartWith("/pwa-icon/512?v=");
    expect(
      fallbackSocialImage(withLogo({ url: "https://cdn.example/l.svg?x=1" })),
    ).toStartWith("/pwa-icon/512?v=");
    expect(fallbackSocialImage(withLogo({ url: "https://cdn.example/l.png" }))).toBe(
      "https://cdn.example/l.png",
    );
    expect(fallbackSocialImage(null)).toStartWith("/pwa-icon/512?v=");
  });

  it("formats other public pages as 'page title | title'", () => {
    const page = {
      pageId: "page-terms",
      slug: "terms",
      name: "Terms of Service",
      title: "Terms of Service",
      description: null,
      layout: [],
      socialImage: null,
      robotsAllowed: null,
      publishedAt: null,
      updatedAt: null,
    };
    const settings = {
      title: "Anita School",
      subtitle: "Just a school",
      logo: { url: "https://example.com/logo.png" },
      themeId: null,
      theme: null,
      codeSnippets: [],
    };

    const metadata = metadataForPublicPage(page, "Terms of Service", settings, false);
    expect(metadata.title).toEqual({ absolute: "Terms of Service | Anita School" });
    expect(metadata.alternates?.canonical).toBeUndefined();
  });

  it("preserves an authored custom title on other public pages", () => {
    const page = {
      pageId: "page-2",
      slug: "about",
      name: "About Us",
      title: "Learn More About Us",
      description: "Our mission and vision.",
      layout: [],
      socialImage: { url: "https://example.com/social.png" },
      robotsAllowed: true,
      publishedAt: null,
      updatedAt: null,
    };
    const settings = {
      title: "Anita School",
      subtitle: "Just a school",
      logo: { url: "https://example.com/logo.png" },
      themeId: null,
      theme: null,
      codeSnippets: [],
    };

    const metadata = metadataForPublicPage(page, "About Us", settings, false);
    expect(metadata.title).toEqual({ absolute: "Learn More About Us | Anita School" });
    expect(metadata.description).toBe("Our mission and vision.");
    expect(metadata.openGraph?.images).toEqual([
      { url: "https://example.com/social.png" },
    ]);
    expect(metadata.robots).toEqual({ index: true, follow: true });
  });

  it("builds canonical paths only when a verified custom host is available", () => {
    const page = {
      pageId: "page-about",
      slug: "about/us",
      name: "About Us",
      title: "About Us",
      description: null,
      layout: [],
      socialImage: null,
      robotsAllowed: null,
      publishedAt: null,
      updatedAt: null,
    };
    const metadata = metadataForPublicPage(page, "About Us", {
      title: "Anita School",
      subtitle: null,
      logo: null,
      themeId: null,
      theme: null,
      codeSnippets: [],
      canonicalHost: "learn.example.com",
    });

    expect(metadata.alternates?.canonical).toBe("/about/us");
  });

  it("keeps the site suffix and the CourseLit icon when the school has no title or logo", () => {
    const page = {
      pageId: "page-product",
      slug: "product-1",
      name: "Product 1",
      title: null,
      description: null,
      layout: [],
      socialImage: null,
      robotsAllowed: null,
      publishedAt: null,
      updatedAt: null,
    };
    const metadata = metadataForPublicPage(page, "Product 1", {
      title: null,
      subtitle: null,
      logo: null,
      themeId: null,
      theme: null,
      codeSnippets: [],
    });

    expect(metadata.title).toEqual({ absolute: "Product 1 | CourseLit" });
    expect(metadata.icons).toMatchObject({ icon: "/icon.svg" });
  });

  it("tells link previews the school's language", () => {
    const base = {
      title: null,
      subtitle: null,
      logo: null,
      themeId: null,
      theme: null,
      codeSnippets: [],
    };
    expect(
      metadataForPublicPage(null, "Home", { ...base, locale: "pt-BR" }, true).openGraph,
    ).toMatchObject({ locale: "pt_BR" });
    expect(metadataForPublicPage(null, "Home", base, true).openGraph).toMatchObject({
      locale: "en_US",
    });
  });
});

describe("metadataForArticle", () => {
  const settings = {
    title: "Anita School",
    subtitle: "Just a school",
    logo: null,
  } as PublicSettings;

  it("describes and pictures a post with its own excerpt and featured image (#1303)", () => {
    const metadata = metadataForArticle(
      {
        title: "Why breaks help",
        slug: "why-breaks-help",
        excerpt: "Two minutes each hour.",
        featuredImage: { url: "https://cdn.example/break.png" },
      },
      settings,
    );
    expect(metadata.title).toBe("Why breaks help");
    expect(metadata.description).toBe("Two minutes each hour.");
    expect(metadata.openGraph).toMatchObject({
      description: "Two minutes each hour.",
      images: [{ url: "https://cdn.example/break.png" }],
    });
    expect(metadata.twitter).toMatchObject({
      images: ["https://cdn.example/break.png"],
    });
  });

  it("falls back to the site's subtitle and picture", () => {
    const metadata = metadataForArticle(
      { title: null, slug: "untitled", excerpt: " ", featuredImage: null },
      settings,
    );
    expect(metadata.title).toBe("untitled");
    expect(metadata.description).toBe("Just a school");
    expect(metadata.openGraph?.images).toEqual([
      { url: fallbackSocialImage(settings) },
    ]);
  });
});

describe("metadataForProductPage (#1396)", () => {
  const page = (robotsAllowed: boolean | null) => ({
    pageId: "page-1",
    slug: "pilot",
    name: "Pilot sales page",
    title: "Pilot",
    description: null,
    layout: [],
    socialImage: null,
    robotsAllowed,
    publishedAt: null,
    updatedAt: null,
  });
  const product = { id: "prd_1", slug: "pilot", title: "Pilot" };

  it("keeps an unlisted product out of search engines whatever its page says", () => {
    for (const stored of [page(true), page(false), page(null), null]) {
      const metadata = metadataForProductPage(stored, { ...product, privacy: "unlisted" });
      expect(metadata.robots).toEqual({ index: false, follow: false });
      expect(metadata.alternates?.canonical).toBe("/p/pilot");
    }
  });

  it("leaves a listed product to its page's own setting", () => {
    const robots = (stored: ReturnType<typeof page> | null) =>
      metadataForProductPage(stored, { ...product, privacy: "public" }).robots;
    expect(robots(page(true))).toEqual({ index: true, follow: true });
    expect(robots(page(false))).toEqual({ index: false, follow: false });
    expect(robots(page(null))).toBeUndefined();
    expect(robots(null)).toBeUndefined();
  });
});
