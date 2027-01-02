// Draws the picture each website page shows when it's shared, and adds it to the page.
//
//   PUPPETEER=/path/to/puppeteer-core CHROME=/path/to/chrome SHARP=/path/to/sharp \
//     node scripts/website/site-pages/social-images.mjs [page ...]
//
// Name pages to redraw only those. It needs network access for the heading and emoji fonts.
// The generated comparison and integration pages add the picture themselves
// (writePages in blocks.mjs), so run their build scripts after adding a page.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { socialImage } from "./blocks.mjs";

const require = createRequire(import.meta.url);
const { default: puppeteer } = await import(
  pathToFileURL(require.resolve(process.env.PUPPETEER ?? "puppeteer-core")).href
);
const sharp = require(process.env.SHARP ?? "sharp");

const root = new URL("../../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const sans = readFileSync(
  new URL("apps/admin/app/fonts/hanken-grotesk-latin.woff2", root),
).toString("base64");
const logo = read("assets/logo.svg");
const pagesDir = new URL("frontlit/pages/", root);
const outDir = new URL("frontlit/assets/social/", root);

/** The homepage has a picture of its own. */
const SKIP = new Set(["index"]);
const wanted = process.argv.slice(2);
const slugs = readdirSync(pagesDir, { recursive: true })
  .filter((name) => name.endsWith(".json"))
  .map((name) => name.slice(0, -5))
  .filter((slug) => !SKIP.has(slug) && (!wanted.length || wanted.includes(slug)));

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
/** `*word*` is the coloured part of a heading. */
const heading = (s) => esc(s).replace(/\*([^*]+)\*/g, "<em>$1</em>");

/** What goes on the right: the page's own illustration, its logos, or our star. */
function art(slug, page) {
  if (slug.startsWith("integrations/")) {
    const file = new URL(
      `frontlit/assets/integrations/${slug.slice("integrations/".length)}-card.webp`,
      root,
    );
    return `<div class="logos"><img src="data:image/webp;base64,${readFileSync(file).toString("base64")}"></div>`;
  }
  const embed = page.layout.find(
    (block) => block.name === "embed" && block.settings.contentType === "script",
  );
  if (!embed) return `<div class="star">${logo}</div>`;
  // Sized to show both platforms, or the chat with its draft below.
  const fit = slug.startsWith("compare/")
    ? " table"
    : slug === "ai-course-builder"
      ? " narrow"
      : "";
  return `<div class="shot"><div class="inner${fit}">${embed.settings.content}</div></div>`;
}

const html = (slug, page) => {
  const hero = page.layout.find((block) => block.name === "hero").settings;
  const size = hero.title.length > 62 ? 52 : hero.title.length > 42 ? 60 : 70;
  return `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Alegreya:wght@700&display=block">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Color+Emoji&display=block">
<style>
@font-face{font-family:"Hanken Grotesk";src:url(data:font/woff2;base64,${sans}) format("woff2");font-weight:100 900}
*{box-sizing:border-box}
body{margin:0;width:1200px;height:630px;overflow:hidden;position:relative;color:#261d16;font-family:"Hanken Grotesk",sans-serif;background:radial-gradient(60% 80% at 100% 0%,rgba(207,123,38,.20),transparent 70%),repeating-linear-gradient(180deg,transparent 0 44px,rgba(38,29,22,.055) 44px 45px),#f9f6f2}
.left{position:absolute;left:60px;top:52px;bottom:52px;width:530px;display:flex;flex-direction:column}
.brand{display:flex;align-items:center;gap:14px;font-size:34px;font-weight:600}
.brand svg{width:46px;height:46px}
.mid{margin:auto 0}
.eyebrow{margin:0 0 14px;color:#b54c3d;font-size:21px;font-weight:600}
h1.og{margin:0;font-family:Alegreya,serif;font-weight:700;font-size:${size}px;line-height:1.06;letter-spacing:-.015em;text-wrap:balance}
h1.og em{font-style:normal;color:#b54c3d}
.url{margin:0;color:#5c544b;font-size:22px;font-weight:500}
.shot{position:absolute;left:640px;top:0;bottom:0;right:0;overflow:hidden}
.inner{position:absolute;left:0;top:64px;width:900px;transform-origin:0 0}
.narrow{width:520px}
.table{width:660px;transform:scale(.79)}
.logos{position:absolute;left:610px;top:0;bottom:0;right:0;display:grid;place-items:center}
.logos img{width:760px;margin:0 -85px;mask-image:radial-gradient(50% 50%,#000 45%,transparent)}
.star{position:absolute;left:690px;top:95px;width:440px;height:440px}
.star svg{width:100%;height:100%}
*,*::before,*::after{animation:none!important;transition:none!important}
</style>
<div class="left"><div class="brand">${logo}CourseLit</div>
<div class="mid"><p class="eyebrow">${esc(hero.preTitle ?? "")}</p><h1 class="og">${heading(hero.title)}</h1></div>
<p class="url">courselit.app${slug === "index" ? "" : `/${slug}`}</p></div>
${art(slug, page)}`;
};

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ["--no-sandbox"],
});
// One tab, one page at a time: Chrome stops drawing tabs in the background.
const tab = await browser.newPage();
await tab.setViewport({ width: 1200, height: 630 });
let total = 0;
for (const slug of slugs) {
  const file = new URL(`${slug}.json`, pagesDir);
  const page = JSON.parse(readFileSync(file, "utf8"));
  await tab.setContent(html(slug, page), { waitUntil: "load" });
  const ok = await tab.evaluate(async () => {
    await document.fonts.load('700 60px "Alegreya"');
    // Servers often have no emoji font, so every element falls back to a web one.
    for (const el of document.querySelectorAll(".shot *"))
      el.style.fontFamily = `${getComputedStyle(el).fontFamily},"Noto Color Emoji"`;
    document.body.getBoundingClientRect();
    await document.fonts.ready;
    const title = document.querySelector("h1.og");
    for (
      let px = Number.parseFloat(getComputedStyle(title).fontSize);
      px > 36 && (title.scrollWidth > 530 || title.offsetHeight > 330);
      px -= 2
    )
      title.style.fontSize = `${px}px`;
    return document.fonts.check('700 60px "Alegreya"');
  });
  if (!ok) throw new Error(`${slug}: the heading font didn't load`);
  const png = await sharp(Buffer.from(await tab.screenshot({ type: "png" })))
    .png({ palette: true, quality: 90, effort: 8 })
    .toBuffer();
  const picture = new URL(`${slug}.png`, outDir);
  mkdirSync(new URL(".", picture), { recursive: true });
  writeFileSync(picture, png);
  total += png.length;
  const { $schema, title, description, socialImage: _, ...rest } = page;
  const next = {
    $schema,
    title,
    description,
    socialImage: socialImage(slug, page),
    ...rest,
  };
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
}
await browser.close();
console.log(`${slugs.length} pictures, ${Math.round(total / 1024)} KB`);
