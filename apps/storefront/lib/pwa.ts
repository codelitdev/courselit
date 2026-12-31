import { themes } from "@frontlit/page-builder/theme";
import type { PublicSettings } from "./courselit-public";
import { isDrawableImage } from "./image-cost";
import { type AddressLookup, fetchPublicImage } from "./public-image-fetch";
import { DEFAULT_SITE_LOGO_URL, siteLogoUrl, siteTitle } from "./site-branding";

/**
 * The installable app (PWA) of a school's site: its web app manifest and the
 * icons the manifest and the home screen use. Every school gets its own
 * manifest, named and colored after the school.
 */

/** Classic theme colors (packages/page-blocks/src/theme.ts), the default. */
const DEFAULT_BACKGROUND = "#f9f6f2";
const DEFAULT_PRIMARY = "#c65b4c";

export const PWA_ICON_VARIANTS = {
  "192": { size: 192, padding: 0.12 },
  "512": { size: 512, padding: 0.12 },
  // Launchers crop maskable icons to a circle or squircle: keep the logo in
  // the middle 60%.
  "maskable-512": { size: 512, padding: 0.22 },
  "apple-touch": { size: 180, padding: 0.12 },
} as const;
export type PwaIconVariant = keyof typeof PWA_ICON_VARIANTS;

export function isPwaIconVariant(value: string): value is PwaIconVariant {
  return Object.hasOwn(PWA_ICON_VARIANTS, value);
}

function hexColor(value: unknown): string | null {
  return typeof value === "string" && /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(value.trim())
    ? value.trim()
    : null;
}

/** The background and accent colors of the school's (light) theme: a customized
 * theme's own, else those of the built-in theme it uses (`resolveSchoolTheme`,
 * which can't be called on the server). */
export function pwaColors(
  settings: Pick<PublicSettings, "theme" | "themeId"> | null | undefined,
): {
  background: string;
  primary: string;
} {
  const themeId = settings?.themeId;
  // CourseLit has its own Classic colors: the defaults above.
  const builtIn =
    themeId && themeId !== "classic"
      ? themes.find((theme) => theme.id === themeId)?.theme.colors.light
      : undefined;
  const colors = (
    settings?.theme as { colors?: { light?: Record<string, unknown> } } | null
  )?.colors?.light;
  return {
    background: hexColor(colors?.background) ?? hexColor(builtIn?.background) ?? DEFAULT_BACKGROUND,
    primary: hexColor(colors?.primary) ?? hexColor(builtIn?.primary) ?? DEFAULT_PRIMARY,
  };
}

/** A short name for the home screen label: launchers cut off around 12 characters. */
export function pwaShortName(title: string): string {
  const trimmed = title.trim();
  if (trimmed.length <= 12) return trimmed;
  const firstWord = trimmed.split(/\s+/)[0] ?? trimmed;
  return firstWord.length <= 12 ? firstWord : `${trimmed.slice(0, 11)}…`;
}

/** Cache-busts icons when the school changes its logo or theme. */
export function pwaIconVersion(
  settings: Pick<PublicSettings, "logo" | "theme" | "themeId"> | null | undefined,
): string {
  const source = `${siteLogoUrl(settings as PublicSettings)}|${JSON.stringify(pwaColors(settings))}`;
  let hash = 0;
  for (let index = 0; index < source.length; index += 1) {
    hash = (hash * 31 + source.charCodeAt(index)) | 0;
  }
  return (hash >>> 0).toString(36);
}

export function pwaIconPath(variant: PwaIconVariant, version: string): string {
  return `/pwa-icon/${variant}?v=${version}`;
}

/** Home screen icons must be square PNGs; a school's logo may be neither. */
export function appleTouchIconPath(
  settings: Pick<PublicSettings, "logo" | "theme" | "themeId"> | null | undefined,
): string {
  return pwaIconPath("apple-touch", pwaIconVersion(settings));
}

export type WebAppManifest = {
  id: string;
  name: string;
  short_name: string;
  description?: string;
  start_url: string;
  scope: string;
  display: "standalone";
  orientation: "any";
  background_color: string;
  theme_color: string;
  lang?: string;
  icons: Array<{ src: string; sizes: string; type: string; purpose: string }>;
  shortcuts: Array<{ name: string; url: string }>;
};

export function buildWebAppManifest(
  settings: PublicSettings | null,
  labels: { dashboard: string; notifications: string },
): WebAppManifest {
  const name = siteTitle(settings);
  const { background } = pwaColors(settings);
  const version = pwaIconVersion(settings);
  const subtitle = settings?.subtitle?.trim();
  return {
    id: "/",
    name,
    short_name: pwaShortName(name),
    ...(subtitle ? { description: subtitle } : {}),
    // Installed, the app opens on the learner's dashboard: that is where
    // they come back to.
    start_url: "/dashboard?source=pwa",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: background,
    theme_color: background,
    ...(settings?.locale ? { lang: settings.locale } : {}),
    icons: [
      {
        src: pwaIconPath("192", version),
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: pwaIconPath("512", version),
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: pwaIconPath("maskable-512", version),
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    shortcuts: [
      { name: labels.dashboard, url: "/dashboard" },
      { name: labels.notifications, url: "/dashboard/notifications" },
    ],
  };
}

/** The CourseLit mark (app/icon.svg) in hex, which the icon renderer reads. */
const DEFAULT_LOGO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><g fill="#c65b4c" fill-opacity="0.18" stroke="#c65b4c" stroke-width="2.6" stroke-linejoin="round"><path d="M32,10 L38,28 L32,34 L26,28 Z"/><path d="M32,10 L38,28 L32,34 L26,28 Z" transform="rotate(90 32 32)"/><path d="M32,10 L38,28 L32,34 L26,28 Z" transform="rotate(180 32 32)"/><path d="M32,10 L38,28 L32,34 L26,28 Z" transform="rotate(270 32 32)"/></g></svg>';

/** Formats the icon renderer (Satori) can draw. WebP, AVIF and GIF are not among them. */
const DRAWABLE_TYPES = new Set(["image/png", "image/jpeg", "image/svg+xml"]);
const MAX_LOGO_BYTES = 2 * 1024 * 1024;

/**
 * The school's logo as a data URL the icon renderer can draw, or null when
 * there is none it can use (then the icon shows the school's initial).
 */
export async function loadDrawableLogo(
  settings: Pick<PublicSettings, "logo"> | null,
  fetcher: typeof fetch = fetch,
  lookup?: AddressLookup,
): Promise<string | null> {
  const url = siteLogoUrl(settings as PublicSettings);
  if (url === DEFAULT_SITE_LOGO_URL) {
    return `data:image/svg+xml;base64,${Buffer.from(DEFAULT_LOGO_SVG).toString("base64")}`;
  }
  // The original first (sharper); the thumbnail is sometimes a PNG where the
  // original is not.
  const candidates = [settings?.logo?.url, settings?.logo?.thumbnailUrl].filter(
    (candidate): candidate is string => typeof candidate === "string",
  );
  for (const candidate of candidates) {
    try {
      const image = await fetchPublicImage(candidate, {
        types: DRAWABLE_TYPES,
        maxBytes: MAX_LOGO_BYTES,
        fetcher,
        lookup,
      });
      if (image && isDrawableImage(image.type, image.bytes)) {
        return `data:${image.type};base64,${image.bytes.toString("base64")}`;
      }
    } catch {
      // Try the next candidate; the initial is the last resort.
    }
  }
  return null;
}

export function schoolInitial(title: string): string {
  const [first] = Array.from(title.trim());
  return (first ?? "C").toLocaleUpperCase();
}
