// Draws the pictures on the integration pages from the official logos in logos/.
//
//   SHARP=/path/to/node_modules/sharp node scripts/website/integration-pages/artwork.mjs
//
// Run it after adding or replacing a logo, and commit the pictures. Each logo sits
// on a white tile with space around it and keeps its own colours and shape, as
// brand guidelines ask. The backgrounds are see-through, so the pictures suit light
// and dark mode.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { builtIn } from "./built-in.mjs";
import { codeSnippets } from "./code-snippets.mjs";

const sharp = createRequire(import.meta.url)(process.env.SHARP ?? "sharp");
const file = (path) => new URL(path, import.meta.url);

/** The brand's main colour, used for the glow behind the tile. */
const COLORS = {
  "google-analytics": "#F9AB00",
  "google-tag-manager": "#4285F4",
  "google-search-console": "#4285F4",
  plausible: "#5850EC",
  matomo: "#3152A0",
  posthog: "#F54E00",
  "microsoft-clarity": "#4F6BED",
  "meta-pixel": "#0081FB",
  "google-ads": "#FBBC04",
  "linkedin-insight-tag": "#0A66C2",
  hubspot: "#FF7A59",
  intercom: "#1F8DED",
  "tawk-to": "#03A84E",
  stripe: "#635BFF",
  razorpay: "#3395FF",
  zoom: "#2D8CFF",
  youtube: "#FF0000",
  "google-sign-in": "#34A853",
  okta: "#5B6BB5",
  "microsoft-entra-id": "#0078D4",
  claude: "#D97757",
  chatgpt: "#10A37F",
};
/** Pages about two services show both. */
const LOGOS = { youtube: ["youtube", "vimeo"] };

const image = (name) => {
  const svg = file(`logos/${name}.svg`);
  if (!existsSync(svg))
    return `data:image/png;base64,${readFileSync(file(`logos/${name}.png`)).toString("base64")}`;
  return `data:image/svg+xml;base64,${readFileSync(svg).toString("base64")}`;
};
const courselit = `data:image/svg+xml;base64,${Buffer.from(
  readFileSync(file("../../../assets/logo.svg"), "utf8")
    .replaceAll("oklch(0.62 0.16 30 / 0.18)", "rgba(198,91,76,.18)")
    .replaceAll("oklch(0.62 0.16 30)", "#c65b4c"),
).toString("base64")}`;

const tile = (href, cx, cy, size, pad = 0.23) => {
  const [x, y, inner] = [cx - size / 2, cy - size / 2, size * (1 - 2 * pad)];
  return `<rect x="${x}" y="${y + size * 0.05}" width="${size}" height="${size}" rx="${size * 0.24}" fill="#261d16" opacity=".16" filter="url(#soft)"/>
<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${size * 0.24}" fill="#fff" stroke="#261d16" stroke-opacity=".1" stroke-width="2"/>
<image href="${href}" x="${x + size * pad}" y="${y + size * pad}" width="${inner}" height="${inner}"/>`;
};

/** Ruled paper. The top of a page already has it, so only the cards draw it. */
const RULES = Array.from(
  { length: 11 },
  (_, i) =>
    `<path d="M0 ${60 * (i + 1)}H1280" stroke="#8a7a6a" stroke-opacity=".16" stroke-width="2"/>`,
).join("");

const art = (
  color,
  inner,
) => `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
<defs>
<filter id="soft" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="16"/></filter>
<radialGradient id="glow" cx=".5" cy=".5" r=".6"><stop offset="0" stop-color="${color}" stop-opacity=".34"/><stop offset="1" stop-color="${color}" stop-opacity=".1"/></radialGradient>
</defs>
<rect width="1280" height="720" fill="url(#glow)"/>${inner}</svg>`;

/** CourseLit joined to the service, for the top of its page. */
const pair = (names) => {
  const right =
    names.length === 1
      ? [[905, 360]]
      : [
          [905, 215],
          [905, 505],
        ];
  const size = names.length === 1 ? 270 : 220;
  const lines = right
    .map(
      ([x, y]) =>
        `<path d="M375 360C640 360 640 ${y} ${x} ${y}" fill="none" stroke="#c65b4c" stroke-width="6" stroke-linecap="round" stroke-dasharray="2 20"/>`,
    )
    .join("");
  return `${lines}${tile(courselit, 375, 360, 270, 0.15)}${names
    .map((name, i) => tile(image(name), ...right[i], size))
    .join("")}`;
};

/** The service alone, for its card on /integrations. */
const card = (names) =>
  RULES +
  names
    .map((name, i) =>
      tile(image(name), 640 + (i - (names.length - 1) / 2) * 400, 360, 340),
    )
    .join("");

await Promise.all(
  [...codeSnippets, ...builtIn].flatMap(({ slug }) => {
    const names = LOGOS[slug] ?? [slug];
    if (!COLORS[slug]) throw new Error(`Add a colour for ${slug}`);
    return [
      ["", pair(names)],
      ["-card", card(names)],
    ].map(([suffix, inner]) =>
      sharp(Buffer.from(art(COLORS[slug], inner)))
        .webp({ quality: 88 })
        .toFile(
          file(`../../../frontlit/assets/integrations/${slug}${suffix}.webp`).pathname,
        ),
    );
  }),
);
