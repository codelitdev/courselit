// Blocks and checks shared by the scripts that generate website pages.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const pagesDir = new URL("../../../frontlit/pages/", import.meta.url);
export const START = "https://dash.courselit.app";

export const esc = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const hero = (settings) => ({
  name: "hero",
  settings: {
    verticalPadding: "py-20",
    background: {
      type: "gradient",
      backgroundImage:
        "linear-gradient(90deg, transparent 0 calc(max(12px, 7% - 60px) - 1px), rgba(198,91,76,.38) calc(max(12px, 7% - 60px) - 1px) calc(max(12px, 7% - 60px) + 1px), transparent calc(max(12px, 7% - 60px) + 1px)), repeating-linear-gradient(180deg, transparent 0 35px, rgba(38,29,22,.075) 35px 36px), radial-gradient(60% 70% at 85% 0%, rgba(207,123,38,.10), transparent 70%)",
      backgroundImageDark:
        "linear-gradient(90deg, transparent 0 calc(max(12px, 7% - 60px) - 1px), rgba(235,131,115,.35) calc(max(12px, 7% - 60px) - 1px) calc(max(12px, 7% - 60px) + 1px), transparent calc(max(12px, 7% - 60px) + 1px)), repeating-linear-gradient(180deg, transparent 0 35px, rgba(235,231,226,.06) 35px 36px), radial-gradient(60% 70% at 85% 0%, rgba(230,160,92,.08), transparent 70%)",
      gradientBackgroundSize: "100% 100%, 100% 36px, 100% 100%",
      gradientBackgroundRepeat: "repeat",
      gradientMaskImage: "linear-gradient(black 75%, transparent)",
    },
    layout: "centered",
    ...settings,
  },
});

export const text = (markdown, settings = {}) => ({
  name: "rich-text",
  settings: {
    verticalPadding: "py-8",
    maxWidth: "max-w-3xl",
    animation: { effect: "none" },
    text: markdown.trim(),
    ...settings,
  },
});

/** The path from a page's file to frontlit/. Pages can be in folders, such as integrations/zoom. */
export const toRoot = (slug) => "../".repeat(slug.split("/").length);

/** The picture shown when a page is shared, drawn by social-images.mjs. */
export const socialImage = (slug, page) => {
  const { title } = page.layout.find((block) => block.name === "hero").settings;
  return {
    url: `${toRoot(slug)}assets/social/${slug}.png`,
    alt: `CourseLit: ${title.replaceAll("*", "")}`,
  };
};

/** Writes the pages, or with --check fails when a file is out of date. */
export function writePages(pages, script) {
  const problems = [];
  const seen = new Map();
  for (const [slug, { $schema, title, description, ...rest }] of Object.entries(
    pages,
  )) {
    const page = {
      $schema,
      title,
      description,
      socialImage: socialImage(slug, rest),
      ...rest,
    };
    if (!existsSync(new URL(`../assets/social/${slug}.png`, pagesDir)))
      problems.push(
        `${slug}: no picture yet, run scripts/website/site-pages/social-images.mjs ${slug}`,
      );
    if (page.title.length > 60)
      problems.push(`${slug}: title is ${page.title.length} characters`);
    if (page.description.length < 120 || page.description.length > 160)
      problems.push(`${slug}: description is ${page.description.length} characters`);
    for (const value of [page.title, page.description]) {
      if (seen.has(value))
        problems.push(`${slug}: same title or description as ${seen.get(value)}`);
      seen.set(value, slug);
    }
    const file = new URL(`${slug}.json`, pagesDir);
    const json = `${JSON.stringify(page, null, 2)}\n`;
    if (!process.argv.includes("--check")) {
      mkdirSync(new URL(".", file), { recursive: true });
      writeFileSync(file, json);
    } else if (!existsSync(file) || readFileSync(file, "utf8") !== json)
      problems.push(`${slug}: out of date, run scripts/website/${script}/build.mjs`);
  }
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`${Object.keys(pages).length} pages OK`);
}
