// Writes the integration pages in frontlit/pages from the data files beside this script.
//
//   node scripts/website/integration-pages/build.mjs           write the pages
//   node scripts/website/integration-pages/build.mjs --check   fail if a page is out of date
//
// Add an integration only when it has something of its own to say: setup that is
// particular to CourseLit, what it can't do, and how to use it for a school.
import { esc, hero, START, text, toRoot, writePages } from "../site-pages/blocks.mjs";
import { builtIn } from "./built-in.mjs";
import { codeSnippets } from "./code-snippets.mjs";

const all = [...codeSnippets, ...builtIn];
const bySlug = Object.fromEntries(all.map((i) => [i.slug, i]));
const pageSlug = (i) => `integrations/${i.slug}`;
/** Drawn by artwork.mjs from the official logos in logos/. */
const picture = (page, i, suffix, alt) => ({
  url: `${toRoot(page)}assets/integrations/${i.slug}${suffix}.webp`,
  alt,
});

const css = `<style>
.cl-int{--cl-fg:var(--foreground,#261d16);--cl-muted-fg:var(--muted-foreground,#5c544b);--cl-card:var(--card,#fefdfb);--cl-border:var(--border,#e2ddd5);--cl-muted:var(--muted,#eeebe5);--cl-accent:#b54c3d;--cl-tint:rgba(198,91,76,.09);color:var(--cl-fg);font:inherit;font-family:"fl-hanken-grotesk","Hanken Grotesk",ui-sans-serif,system-ui,sans-serif;max-width:46rem;margin:0 auto;line-height:1.5}
:host(.dark) .cl-int,.dark .cl-int{--cl-accent:#eb8373;--cl-tint:rgba(235,131,115,.12)}
.cl-int *{box-sizing:border-box}
.cl-int .cl-card{border:1px solid var(--cl-border);border-radius:18px;background:var(--cl-card);overflow:hidden}
.cl-int dl{margin:0}
.cl-int .cl-row{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:4px 20px;padding:14px 22px;border-bottom:1px solid var(--cl-border)}
.cl-int .cl-row:last-child{border-bottom:0}
.cl-int dt{color:var(--cl-muted-fg)}
.cl-int dd{margin:0;font-weight:500;overflow-wrap:anywhere}
.cl-int .cl-dlg{padding:22px}
.cl-int .cl-dlg p{margin:0}
.cl-int .cl-h{font-weight:600;font-size:1.1rem;margin-bottom:16px!important}
.cl-int .cl-l{font-weight:600;font-size:.9rem;margin:16px 0 6px!important}
.cl-int .cl-in{border:1px solid var(--cl-border);border-radius:12px;padding:10px 14px}
.cl-int pre{margin:0;border:1px solid var(--cl-border);border-radius:12px;padding:12px 14px;font-family:"fl-spline-sans-mono","Spline Sans Mono",ui-monospace,monospace;font-size:.8rem;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--cl-muted-fg)}
.cl-int .cl-opts{display:flex;flex-wrap:wrap;gap:8px}
.cl-int .cl-opt{display:inline-flex;align-items:center;gap:8px;border:1px solid var(--cl-border);border-radius:12px;padding:8px 14px;color:var(--cl-muted-fg)}
.cl-int .cl-opt i{width:14px;height:14px;border-radius:50%;border:1.5px solid currentColor}
.cl-int .cl-on{border-color:var(--cl-accent);background:var(--cl-tint);color:var(--cl-fg);font-weight:600}
.cl-int .cl-on i{border:4px solid var(--cl-accent)}
.cl-int .cl-scroll{overflow-x:auto}
.cl-int table{width:100%;border-collapse:collapse;font-size:.95rem}
.cl-int th,.cl-int td{padding:12px 18px;text-align:left;vertical-align:top;border-bottom:1px solid var(--cl-border)}
.cl-int thead th{font-weight:600;background:var(--cl-muted)}
.cl-int tbody th{font-weight:500}
.cl-int tbody tr:last-child>*{border-bottom:0}
.cl-int code{font-family:"fl-spline-sans-mono","Spline Sans Mono",ui-monospace,monospace;font-size:.9em}
.cl-int .cl-note{margin:12px 4px 0;color:var(--cl-muted-fg);font-size:.875rem}
@media(max-width:560px){.cl-int .cl-row{grid-template-columns:1fr}}
</style>`;

const embed = (cssId, inner) => ({
  name: "embed",
  settings: {
    cssId,
    verticalPadding: "py-8",
    contentType: "script",
    content: `<div class="cl-int">\n${css}\n${inner}\n</div>`,
  },
});

const options = (values, selected) =>
  `<div class="cl-opts">${values
    .map(
      (v) => `<span class="cl-opt${v === selected ? " cl-on" : ""}"><i></i>${v}</span>`,
    )
    .join("")}</div>`;

/** A copy of the dashboard's Add snippet dialog, filled in for this integration. */
const dialog = ({ name, snippet }) =>
  embed(
    "settings",
    `<div class="cl-card cl-dlg" role="img" aria-label="${esc(
      `The Add snippet dialog with the name ${name}, location ${snippet.location} and cookie category ${snippet.category}`,
    )}">
<p class="cl-h">Add snippet</p>
<p class="cl-l">Name</p>
<div class="cl-in">${esc(name)}</div>
<p class="cl-l">Code</p>
<pre>${esc(snippet.preview)}
…</pre>
<p class="cl-l">Location</p>
${options(["Head", "Body"], snippet.location)}
<p class="cl-l">Cookie category</p>
${options(["Necessary", "Preferences", "Analytics", "Marketing"], snippet.category)}
</div>
<p class="cl-note">What to choose in CourseLit. Code snippets are part of Pro, Business and self-hosted CourseLit. During a free trial, they run only for you as the school's owner.</p>`,
  );

const facts = (i) =>
  embed(
    "details",
    `<dl class="cl-card">\n${i.facts
      .map(
        ([label, value]) =>
          `<div class="cl-row"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`,
      )
      .join("\n")}\n</dl>`,
  );

const inline = (value) => esc(value).replace(/`([^`]+)`/g, "<code>$1</code>");

/** The text block can't show Markdown tables, so each one becomes a block of its own. */
const bodyBlocks = (markdown) =>
  markdown
    .split(/((?:^\|.*\|$\n?)+)/m)
    .filter((part) => part.trim())
    .map((part, index) => {
      if (!part.startsWith("|")) return text(part);
      const [head, , ...rows] = part
        .trim()
        .split("\n")
        .map((line) =>
          line
            .slice(1, -1)
            .split("|")
            .map((value) => value.trim()),
        );
      const row = ([first, ...rest]) =>
        `<tr><th scope="row">${inline(first)}</th>${rest.map((v) => `<td>${inline(v)}</td>`).join("")}</tr>`;
      return embed(
        `table-${index}`,
        `<div class="cl-card cl-scroll" role="region" aria-label="${esc(head.filter(Boolean).join(", "))}" tabindex="0"><table><thead><tr>${head
          .map((value) =>
            value ? `<th scope="col">${inline(value)}</th>` : "<td></td>",
          )
          .join(
            "",
          )}</tr></thead><tbody>${rows.map(row).join("")}</tbody></table></div>`,
      );
    });

const SNIPPET_DOCS = [
  ["Add code to every page", "/docs/website/code-injection"],
  ["Cookie consent banner", "/docs/website/cookie-consent"],
];

const list = (links) => links.map(([label, url]) => `- [${label}](${url})`).join("\n");

/** The hero's paper without its margin line, which would cross left-aligned text. */
const splitBackground = (() => {
  const { background } = hero({}).settings;
  const withoutLine = (value) =>
    value.slice(value.indexOf("repeating-linear-gradient"));
  return {
    ...background,
    backgroundImage: withoutLine(background.backgroundImage),
    backgroundImageDark: withoutLine(background.backgroundImageDark),
    gradientBackgroundSize: "100% 36px, 100% 100%",
  };
})();

const integrationPage = (i) => ({
  $schema: "https://frontlit.app/schema/page.v1.json",
  title: i.title,
  description: i.description,
  layout: [
    hero({
      layout: "normal",
      background: splitBackground,
      alignment: "right",
      mediaRadius: 6,
      media: picture(pageSlug(i), i, "", `CourseLit connected to ${i.name}`),
      preTitle: "Integration",
      title: `CourseLit and *${i.name}*`,
      titleLevel: "h1",
      description: i.hero,
      buttonCaption: "Start free trial",
      buttonAction: START,
      secondaryButtonCaption: "See the steps",
      secondaryButtonAction: "#steps",
    }),
    {
      name: "featured",
      settings: {
        cssId: "steps",
        layout: "numbered",
        title: "Set it up",
        description: "",
        items: i.steps.map(([title, description]) => ({ title, description })),
      },
    },
    i.snippet ? dialog(i) : facts(i),
    ...(i.code
      ? [
          {
            name: "code-snippet",
            settings: {
              cssId: "code",
              verticalPadding: "py-8",
              code: i.code,
              showPrompt: false,
              caption: i.codeCaption,
            },
          },
        ]
      : []),
    ...bodyBlocks(i.body),
    {
      name: "faq",
      settings: {
        cssId: "faq",
        layout: "list",
        maxWidth: "max-w-3xl",
        title: `${i.name} questions`,
        items: i.faq.map(([question, answer]) => ({ question, answer })),
      },
    },
    text(
      `## Read more\n\n${list([
        ...(i.docs ?? SNIPPET_DOCS),
        ...(i.sources ?? []),
      ])}\n\n## Related integrations\n\n${list([
        ...i.related.map((slug) => [bySlug[slug].name, `/${pageSlug(bySlug[slug])}`]),
        ["All integrations", "/integrations"],
      ])}`,
    ),
    {
      name: "banner",
      settings: {
        layout: "boxed",
        title: "Set up your school first",
        description:
          "Add a course, connect your tools and see how it feels for 14 days.",
        buttonCaption: "Start free trial",
        buttonAction: START,
        secondaryButtonCaption: "See pricing",
        secondaryButtonAction: "/pricing",
      },
    },
  ],
});

const GROUPS = [
  [
    "analytics",
    "Analytics and search",
    "See where visitors come from and what they do on your site.",
  ],
  ["ads", "Advertising", "Find out which ads sell your courses."],
  ["chat", "Chat and CRM", "Talk to visitors, and keep your sales team in the loop."],
  ["payments", "Payments", "Get paid in your own account. We take no cut."],
  ["teach", "Teaching", "Bring live classes and videos into your lessons."],
  ["signin", "Sign-in", "Let learners in with an account they already have."],
  ["ai", "AI assistants", "Have an assistant do the setup, with your permission."],
];

const hub = {
  $schema: "https://frontlit.app/schema/page.v1.json",
  title: "Integrations for your online school",
  description:
    "Connect your CourseLit school to Google Analytics, Meta Pixel, Stripe, Zoom, Okta, Claude and more. Each guide shows the setup steps and the limits.",
  layout: [
    hero({
      preTitle: "Integrations",
      title: "Works with *the tools you use*",
      titleLevel: "h1",
      description:
        "Analytics, ads, chat, payments, live classes and sign-in. Each guide has the steps, the settings to choose and what to watch out for.",
      buttonCaption: "Start free trial",
      buttonAction: START,
      secondaryButtonCaption: "Add your own code",
      secondaryButtonAction: "#any-tool",
    }),
    ...GROUPS.map(([id, title, description]) => ({
      name: "grid",
      settings: {
        cssId: id,
        verticalPadding: "py-10",
        title,
        description,
        buttonCaption: "",
        buttonAction: "",
        // Two cards get a narrower section, so every card is the same size.
        ...(all.filter((i) => i.group === id).length === 2
          ? { columns: 2, maxWidth: "max-w-4xl" }
          : { columns: 3 }),
        items: all
          .filter((i) => i.group === id)
          .map((i) => ({
            title: i.name,
            description: i.card,
            media: picture("integrations", i, "-card", `${i.name} logo`),
            buttonCaption: `Set up ${i.name}`,
            buttonAction: `/${pageSlug(i)}`,
          })),
      },
    })),
    text(
      `## Any other tool that gives you a script

If a service tells you to paste some code into your website, you can use it with CourseLit. Open **Website**, **Settings**, **Code Injection** and click **Add snippet**. You can add up to 30, and each one runs on every page of your site. That covers most analytics tools, ad pixels, heatmaps and chat widgets, such as Hotjar, Crisp, Fathom and the TikTok Pixel.

For each snippet, you choose whether it goes in the head or the body, and which cookie category it belongs to. CourseLit then shows visitors a cookie banner, holds the code back until they agree, and keeps a log of their choices.

[Read how code snippets work](/docs/website/code-injection)

## Forms and widgets inside a lesson

To show something in one place, such as a booking form or an interactive exercise, use an **Embed** block in the lesson or on a page. Paste the tool's embed code and it appears right there.

## Connect your own systems

CourseLit has a [REST API](/developers) on every plan. Use it to enrol people from your own app, or to copy progress into a report.

There's no Zapier app yet, and CourseLit doesn't send webhooks. To react to a sale or a completed lesson, your code checks the API on a schedule.`,
      { cssId: "any-tool" },
    ),
    {
      name: "faq",
      settings: {
        cssId: "faq",
        layout: "list",
        maxWidth: "max-w-3xl",
        title: "Questions about integrations",
        items: [
          {
            question: "Which plan do I need?",
            answer:
              "Code snippets, payments, Google sign-in, live sessions and AI assistants are part of Pro and Business. SAML single sign-on, with Okta or Microsoft Entra ID, needs Business. Self-hosted CourseLit includes all of them.",
          },
          {
            question: "Can I test a snippet during the free trial?",
            answer:
              "Yes. During the trial your snippets run only for you, as the school's owner, while you're signed in. They go live for everyone with a paid plan.",
          },
          {
            question: "Will snippets slow down my site?",
            answer:
              "CourseLit adds them after the page has loaded, so they don't hold up your content. Every script still has a cost, so remove the ones you no longer use.",
          },
        ],
      },
    },
    {
      name: "banner",
      settings: {
        layout: "boxed",
        title: "Bring your tools with you",
        description: "Start a 14-day trial, add a course and connect what you need.",
        buttonCaption: "Start free trial",
        buttonAction: START,
        secondaryButtonCaption: "See all features",
        secondaryButtonAction: "/features",
      },
    },
  ],
};

writePages(
  {
    integrations: hub,
    ...Object.fromEntries(all.map((i) => [pageSlug(i), integrationPage(i)])),
  },
  "integration-pages",
);
