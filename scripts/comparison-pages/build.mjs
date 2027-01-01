// Writes the comparison pages in frontlit/pages from the data files beside this script.
//
//   node scripts/comparison-pages/build.mjs           write the pages
//   node scripts/comparison-pages/build.mjs --check   fail if a page is out of date
import { readFileSync, writeFileSync } from "node:fs";
import { communityPlatforms } from "./community-platforms.mjs";
import { coursePlatforms } from "./course-platforms.mjs";
import { PRO_MONTH, PRO_YEAR } from "./courselit.mjs";
import { feeCalculator } from "./fee-calculator.mjs";
import { selfHostedPlatforms } from "./self-hosted-platforms.mjs";

const pagesDir = new URL("../../frontlit/pages/", import.meta.url);
const all = [...coursePlatforms, ...communityPlatforms, ...selfHostedPlatforms];
const bySlug = Object.fromEntries(all.map((c) => [c.slug, c]));
const START = "https://dash.courselit.app";
const SAMPLE_SALES = [500, 1000, 5000, 10000];
const SAMPLE_PRICE = 100;

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const money = (n) =>
  `$${n.toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;

const hero = (settings) => ({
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

const text = (markdown, settings = {}) => ({
  name: "rich-text",
  settings: {
    verticalPadding: "py-8",
    maxWidth: "max-w-3xl",
    animation: { effect: "none" },
    text: markdown.trim(),
    ...settings,
  },
});

const tableCss = (width) => `<style>
.cl-cmp{--cl-fg:var(--foreground,#261d16);--cl-muted-fg:var(--muted-foreground,#5c544b);--cl-card:var(--card,#fefdfb);--cl-border:var(--border,#e2ddd5);--cl-muted:var(--muted,#eeebe5);--cl-accent:#b54c3d;--cl-tint:rgba(198,91,76,.07);color:var(--cl-fg);font:inherit;font-family:"fl-hanken-grotesk","Hanken Grotesk",ui-sans-serif,system-ui,sans-serif;max-width:61rem;margin:0 auto}
:host(.dark) .cl-cmp,.dark .cl-cmp{--cl-accent:#eb8373;--cl-tint:rgba(235,131,115,.09)}
.cl-cmp *{box-sizing:border-box}
.cl-cmp .cl-scroll{overflow-x:auto;border:1px solid var(--cl-border);border-radius:16px;background:var(--cl-card)}
.cl-cmp table{width:100%;min-width:${width}px;border-collapse:collapse;font-size:.95rem;line-height:1.45}
.cl-cmp caption{text-align:left;padding:14px 16px;font-weight:600;border-bottom:1px solid var(--cl-border)}
.cl-cmp th,.cl-cmp td{padding:12px 16px;text-align:left;border-bottom:1px solid var(--cl-border);vertical-align:top}
.cl-cmp thead th{font-weight:600}
.cl-cmp tbody th{font-weight:400}
.cl-cmp .cl-us{background:var(--cl-tint)}
.cl-cmp .cl-group th{background:var(--cl-muted);font-size:.8rem;color:var(--cl-muted-fg);font-weight:600;padding:8px 16px}
.cl-cmp tr:last-child th,.cl-cmp tr:last-child td{border-bottom:0}
.cl-cmp .cl-yes{color:var(--cl-accent);font-weight:600}
.cl-cmp a{color:var(--cl-accent)}
@media(max-width:640px){
.cl-cmp .cl-stack,.cl-cmp .cl-fit{min-width:0}
.cl-cmp .cl-fit{font-size:.85rem}
.cl-cmp .cl-fit th,.cl-cmp .cl-fit td{padding:10px 8px}
.cl-cmp .cl-stack,.cl-cmp .cl-stack thead,.cl-cmp .cl-stack tbody{display:block}
.cl-cmp .cl-stack tr{display:grid;grid-template-columns:1fr 1fr;border-bottom:1px solid var(--cl-border)}
.cl-cmp .cl-stack tr:last-child{border-bottom:0}
.cl-cmp .cl-stack thead tr{border-bottom:1px solid var(--cl-border)}
.cl-cmp .cl-stack th,.cl-cmp .cl-stack td{border-bottom:0;width:auto!important}
.cl-cmp .cl-stack tbody th{grid-column:1/-1;font-weight:600}
.cl-cmp .cl-stack tbody tr:not(.cl-group) th{padding-bottom:4px}
.cl-cmp .cl-stack thead th:first-child{display:none}
}
.cl-cmp .cl-note{margin:12px 4px 0;color:var(--cl-muted-fg);font-size:.875rem;line-height:1.5}
</style>`;

const cell = (value, us) =>
  `<td role="cell"${us ? ' class="cl-us"' : ""}>${
    value === "y" ? '<span class="cl-yes">✓ Yes</span>' : esc(value)
  }</td>`;

const embed = (cssId, label, width, table, note) => ({
  name: "embed",
  settings: {
    cssId,
    verticalPadding: "py-6",
    contentType: "script",
    content: `<div class="cl-cmp">\n${tableCss(width)}\n<div class="cl-scroll" role="region" aria-label="${esc(label)}" tabindex="0">\n${table}\n</div>${
      note ? `\n<p class="cl-note">${esc(note)}</p>` : ""
    }\n</div>`,
  },
});

const featureTable = (c) =>
  embed(
    "compare",
    `CourseLit and ${c.name} compared`,
    560,
    `<table class="cl-stack" role="table">
<thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col" style="width:26%">Compare</th><th role="columnheader" scope="col" class="cl-us" style="width:37%">CourseLit</th><th role="columnheader" scope="col">${esc(c.name)}</th></tr></thead>
<tbody role="rowgroup">
${c.rows
  .map((row) =>
    row.length === 1
      ? `<tr role="row" class="cl-group"><th role="rowheader" colspan="3" scope="colgroup">${esc(row[0])}</th></tr>`
      : `<tr role="row"><th role="rowheader" scope="row">${esc(row[0])}</th>${cell(row[1], true)}${cell(row[2])}</tr>`,
  )
  .join("\n")}
</tbody>
</table>`,
    `${c.name}'s details come from the public pages listed below, checked on ${c.checked}.`,
  );

const monthlyCost = (plan, sales) =>
  plan.sub +
  ((plan.pct ?? 0) / 100) * sales +
  (plan.flat ?? 0) * (sales / SAMPLE_PRICE);

const costTable = (c) => {
  const us = {
    name: "CourseLit Pro",
    sub: c.monthly ? PRO_MONTH : PRO_YEAR / 12,
  };
  const row = (plan, isUs) =>
    `<tr><th scope="row"${isUs ? ' class="cl-us"' : ""}>${esc(plan.name)}</th>${SAMPLE_SALES.map(
      (sales) =>
        cell(
          money(
            Math.round(monthlyCost(plan, sales) * (isUs ? 100 : 1)) / (isUs ? 100 : 1),
          ),
          isUs,
        ),
    ).join("")}</tr>`;
  return embed(
    "cost",
    "Monthly cost at different sales levels",
    520,
    `<table class="cl-fit">
<thead><tr><th scope="col">Plan</th>${SAMPLE_SALES.map((s) => `<th scope="col">${money(s)} in sales</th>`).join("")}</tr></thead>
<tbody>
${[row(us, true), ...c.plans.map((p) => row(p))].join("\n")}
</tbody>
</table>`,
    c.costNote,
  );
};

const link = (slug) => `[CourseLit vs ${bySlug[slug].name}](/courselit-vs-${slug})`;

const comparisonPage = (c) => ({
  $schema: "https://frontlit.app/schema/page.v1.json",
  title: c.title,
  description: c.description,
  layout: [
    hero({
      preTitle: "Comparison",
      title: `CourseLit vs *${c.name}*`,
      titleLevel: "h1",
      description: c.hero,
      buttonCaption: "Start free trial",
      buttonAction: START,
      secondaryButtonCaption: "See the table",
      secondaryButtonAction: "#compare",
      smallPrint: `We make CourseLit, so we've linked our sources. Checked ${c.checked}.`,
    }),
    text(`## The short answer\n\n${c.short}`),
    text(`## CourseLit and ${c.name} side by side`, {
      verticalPadding: "py-0",
      maxWidth: "max-w-5xl",
    }),
    featureTable(c),
    ...(c.plans
      ? [
          text(
            `## What you'd pay each month\n\nThis is the subscription, billed ${
              c.monthly ? "monthly" : "yearly"
            }, plus any fee the platform takes from your sales. Card processing isn't included. [Try your own numbers](/course-platform-fees).`,
            { verticalPadding: "py-0", maxWidth: "max-w-5xl" },
          ),
          costTable(c),
        ]
      : []),
    text(c.body),
    text(c.better),
    {
      name: "faq",
      settings: {
        cssId: "faq",
        layout: "list",
        maxWidth: "max-w-3xl",
        title: `CourseLit and ${c.name}: common questions`,
        items: c.faq.map(([question, answer]) => ({ question, answer })),
      },
    },
    text(
      `## Sources\n\nPrices and features change. Last checked on ${c.checked}. If something is out of date, [tell us](/help) and we'll fix it.\n\n${[
        ...c.sources.map(([label, url]) => `- [${label}](${url})`),
        "- [CourseLit pricing](/pricing)",
      ].join("\n")}\n\n## Keep comparing\n\n${[
        ...c.related.map((slug) => `- ${link(slug)}`),
        "- [All comparisons](/compare)",
      ].join("\n")}`,
    ),
    {
      name: "banner",
      settings: {
        layout: "boxed",
        title: "See it with your own course",
        description: "Set up your school, add a lesson and look around for 14 days.",
        buttonCaption: "Start free trial",
        buttonAction: START,
        secondaryButtonCaption: "See pricing",
        secondaryButtonAction: "/pricing",
      },
    },
  ],
});

const HUB_ROWS = [
  [
    "CourseLit",
    "$290 on Pro",
    "None",
    "Yes, free",
    "Selling courses, downloads and a community from your own site",
  ],
  [
    "kajabi",
    "$1,716",
    "None*",
    "No",
    "Established creators who want a full marketing suite",
  ],
  [
    "teachable",
    "$348",
    "7.5% on Starter, then none*",
    "No",
    "Course sellers who want student apps and tax handled",
  ],
  ["thinkific", "$978", "None*", "No", "Selling training to companies"],
  [
    "podia",
    "$504",
    "5% on Mover, then none",
    "No",
    "Solo creators who use affiliates and PayPal",
  ],
  [
    "learnworlds",
    "$528",
    "$5 per enrolment on Starter, then none",
    "No",
    "SCORM training and interactive lessons",
  ],
  [
    "skool",
    "$9 a month",
    "10% on Hobby. On Pro, 2.9%, about what card processing costs",
    "No",
    "A simple paid community",
  ],
  ["circle", "$1,068", "0.5% to 2%", "No", "Busy communities that want native apps"],
  ["mighty-networks", "$950", "0.5% to 2%", "No", "Member networks"],
  [
    "learnhouse",
    "$564",
    "None",
    "Yes, payments need its Enterprise Edition",
    "Free courses on your own server",
  ],
  ["moodle", "Priced by users", "None listed", "Yes, free", "Schools and universities"],
  [
    "open-edx",
    "Through partners",
    "None listed",
    "Yes, free",
    "Very large programmes with a technical team",
  ],
  [
    "learndash",
    "$350 plus hosting",
    "None listed",
    "Yes, on WordPress",
    "Existing WordPress sites",
  ],
];

const group = (title, intro, list) =>
  `## ${title}\n\n${intro}\n\n${list
    .map((c) => `- **[CourseLit vs ${c.name}](/courselit-vs-${c.slug}).** ${c.hub}`)
    .join("\n")}`;

const hub = {
  $schema: "https://frontlit.app/schema/page.v1.json",
  title: "Compare CourseLit with 12 course platforms",
  description:
    "See how CourseLit compares with Kajabi, Teachable, Thinkific, Moodle, Skool and more on price, sales fees and self-hosting, and who each one suits best.",
  layout: [
    hero({
      preTitle: "Comparisons",
      title: "Find the course platform *that fits you*",
      titleLevel: "h1",
      description:
        "Prices, fees and honest advice on 12 alternatives, including when you should pick one of them over CourseLit.",
      buttonCaption: "Work out your fees",
      buttonAction: "/course-platform-fees",
      secondaryButtonCaption: "See CourseLit pricing",
      secondaryButtonAction: "/pricing",
    }),
    text("## All of them at a glance", {
      verticalPadding: "py-0",
      maxWidth: "max-w-5xl",
    }),
    embed(
      "compare",
      "Course platforms compared",
      820,
      `<table>
<thead><tr><th scope="col">Platform</th><th scope="col">Cheapest year</th><th scope="col">Cut of your sales</th><th scope="col">Self-hosting</th><th scope="col">Suits</th></tr></thead>
<tbody>
${HUB_ROWS.map(([slug, ...cells]) => {
  const c = bySlug[slug];
  const name = c ? `<a href="/courselit-vs-${slug}">${esc(c.name)}</a>` : slug;
  return `<tr><th scope="row"${c ? "" : ' class="cl-us"'}>${name}</th>${cells.map((v) => cell(v, !c)).join("")}</tr>`;
}).join("\n")}
</tbody>
</table>`,
      "US dollars, before card processing. *These platforms add a fee if you connect your own payment account instead of using theirs. Each page lists its sources and the date we checked.",
    ),
    text(
      [
        group(
          "Hosted course platforms",
          "You sign up, upload your course and sell. They differ most in what they cap and what they take from each sale.",
          coursePlatforms,
        ),
        group(
          "Community platforms",
          "Here the members' area comes first, and courses live inside it.",
          communityPlatforms,
        ),
        group(
          "Platforms you can run yourself",
          "You control the server and the data. Check what's missing from the free version, and who will look after it.",
          selfHostedPlatforms,
        ),
      ].join("\n\n"),
    ),
    text(`## Four questions that narrow it down

### What will you sell most?

If it's courses, start with the course platforms. If people pay mainly to be around each other, a community platform will feel more natural.

### How much do you sell each month?

A plan with a 5% or 10% fee can be the cheapest at the start and the most expensive a year later. Put your numbers in the [fee calculator](/course-platform-fees).

### Who needs to sign in, and how?

Company training often brings requests for SCORM and single sign-on. Check which plan includes them, because the jump can be large.

### Could you leave?

Ask what you can export and whether the payment account is yours. Open-source platforms give you one more way out: you can run the software yourself.`),
    text(`## How we compare

We make CourseLit, so we're not neutral. To keep these pages useful, we take prices and limits from each company's public pages, link to them and show the date we checked. When a page doesn't mention a feature, we say it isn't listed. We don't assume it's missing. Each page also says when the other platform is the better choice.

Found a mistake? [Tell us](/help) and we'll correct it.`),
    {
      name: "banner",
      settings: {
        layout: "boxed",
        title: "Try CourseLit with a real course",
        description: "You have 14 days to set up your school and see how it feels.",
        buttonCaption: "Start free trial",
        buttonAction: START,
        secondaryButtonCaption: "See all features",
        secondaryButtonAction: "/features",
      },
    },
  ],
};

const pages = {
  compare: hub,
  "course-platform-fees": feeCalculator({ all, hero, text, START, monthlyCost }),
  ...Object.fromEntries(all.map((c) => [`courselit-vs-${c.slug}`, comparisonPage(c)])),
};

const problems = [];
const seen = new Map();
for (const [slug, page] of Object.entries(pages)) {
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
  if (!process.argv.includes("--check")) writeFileSync(file, json);
  else if (readFileSync(file, "utf8") !== json)
    problems.push(`${slug}: out of date, run build.mjs`);
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`${Object.keys(pages).length} pages OK`);
