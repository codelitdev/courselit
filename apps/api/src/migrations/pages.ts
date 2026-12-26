/**
 * A v0 school's website: its pages, theme and menus (the shared header and
 * footer) → 1.0's website pages, themes and settings.
 *
 * v0's page builder is where 1.0's started, so most blocks keep their name
 * and settings. What changed:
 *
 * - Header and footer are shared, as in v0. The header keeps its links (a
 *   button link stays a button); the footer's sections become columns.
 * - Rich text stays rich text where the 1.0 block takes it; FAQ answers,
 *   grid cards and pricing tiers take plain text, so their text is kept
 *   without formatting.
 * - Font sizes and the per-block colours v0 had are dropped: 1.0 styles
 *   blocks from the theme.
 * - A product's or community's page becomes its sales page: v0's banner is
 *   the product (or community) block, and its content block is the course
 *   curriculum. Products and communities without a v0 page get the
 *   standard sales page.
 * - v0's featured-products block becomes a grid with a card for each
 *   product it named, linking to its sales page.
 * - Files on pages are cataloged under their v0 MediaLit ID, like the rest.
 * - Custom themes move as they are (v0 and 1.0 share the theme format);
 *   the school keeps the theme it used.
 * - Blocks 1.0 doesn't have are left out, with a warning.
 */
import { type Clock, createPublicId, uuidv7 } from "@codelitdev/platform";
import { slugify } from "@courselit/api-contract/slugs";
import { blockDefaults } from "@frontlit/page-builder/schema";
import { and, eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import type { SharedWidgetsRow, WebsiteWidgetRow } from "../db/schema/website.js";
import { mediaRefFromCatalog, syncMediaReferencesForContent } from "../media.js";
import type { AppDb } from "../types.js";
import {
  DEFAULT_SHARED_WIDGETS,
  WEBSITE_THEME_PUBLIC_ID_PREFIX,
  ensureSalesPage,
  pageSlugTaken,
  uniqueSlug,
  WEBSITE_PAGE_PUBLIC_ID_PREFIX,
} from "../website.js";
import { catalogV0Media, parseV0Media } from "./v0-media.js";

const SOURCE_SYSTEM = "courselit-mongo";
const PAGES = "pages";
const THEMES = "userthemes";

/** Built-in themes v0 and 1.0 both have, under the same ID. */
const BUILT_IN_THEMES = new Set(["classic", "studio", "midnight", "editorial", "neobrutalism", "terminal"]);
/** Pages 1.0 makes for every school, which a v0 page of the same ID fills. */
const SYSTEM_PAGES: Record<string, string> = { homepage: "", terms: "terms", privacy: "privacy" };
const PADDINGS = new Set(["py-0", "py-4", "py-6", "py-8", "py-10", "py-12", "py-16", "py-20", "py-24", "py-32", "py-40", "py-48", "py-56", "py-64"]);
const MAX_WIDTHS = new Set(["max-w-2xl", "max-w-3xl", "max-w-4xl", "max-w-5xl", "max-w-6xl"]);
const ALIGNMENTS = new Set(["left", "center", "right"]);

type JsonRecord = Record<string, unknown>;
type PageKind = "site" | "product" | "community";

export type PageImportCounts = {
  seen: number;
  ready: number;
  imported: number;
  alreadyMapped: number;
  rejected: number;
  pages: number;
  salesPages: number;
  /** Products and communities without a v0 page, given the standard one. */
  standardSalesPages: number;
  /** v0's blog listing and pages of things that didn't move as products. */
  pagesSkipped: number;
  blocks: number;
  blocksDropped: number;
  /** Links to v0's `/p/<page>` addresses, pointed at the page's 1.0 address. */
  linksRewritten: number;
  themes: number;
};

export type PageImportRejection = {
  sourceCollection: string;
  sourceId: string | null;
  code: "invalid_record" | "invalid_id" | "duplicate_source_id" | "theme_invalid";
  details?: Record<string, string | number | boolean | null>;
};

export type PageImportWarning = {
  sourceId: string;
  code:
    | "block_dropped"
    | "featured_products_adapted"
    | "page_slug_changed"
    | "community_page_merged"
    | "sales_page_slug_taken"
    | "theme_not_found";
  details?: Record<string, string | number | boolean | null>;
};

export type PageImportResult = {
  runId: string;
  sourceSystem: string;
  mode: "dry_run" | "apply";
  status: "succeeded";
  counts: PageImportCounts;
  rejectionByCode: Record<string, number>;
  rejections: PageImportRejection[];
  warnings: PageImportWarning[];
};

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function idValue(value: unknown): string | null {
  const object = asRecord(value);
  if (object && typeof object.$oid === "string") return object.$oid.trim() || null;
  return stringValue(value);
}

function dateValue(value: unknown): Date | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  const object = asRecord(value);
  if (object?.$date !== undefined) return dateValue(object.$date);
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function isDoc(value: unknown): boolean {
  return asRecord(value)?.type === "doc";
}

/** The text of a rich-text document, its blocks on separate lines. */
export function docText(value: unknown): string {
  if (typeof value === "string") return value;
  const lines: string[] = [];
  let current = "";
  const visit = (node: unknown) => {
    const record = asRecord(node);
    if (!record) return;
    if (record.type === "text" && typeof record.text === "string") current += record.text;
    if (record.type === "hardBreak") current += "\n";
    if (Array.isArray(record.content)) for (const child of record.content) visit(child);
    if (record.type !== "text" && record.type !== "hardBreak" && record.type !== "doc" && current.trim()) {
      lines.push(current.trim());
      current = "";
    }
  };
  visit(value);
  if (current.trim()) lines.push(current.trim());
  return lines.join("\n");
}

/** Settings 1.0 reads the same way v0 did, copied when set and valid. */
function sectionSettings(settings: JsonRecord): JsonRecord {
  const out: JsonRecord = {};
  const cssId = stringValue(settings.cssId);
  if (cssId) out.cssId = cssId;
  if (PADDINGS.has(settings.verticalPadding as string)) out.verticalPadding = settings.verticalPadding;
  if (MAX_WIDTHS.has(settings.maxWidth as string)) out.maxWidth = settings.maxWidth;
  return out;
}

/** Defaults that choose a look, which a moved block may keep. */
const STYLE_SETTINGS = new Set([
  "alignment",
  "contentAlignment",
  "headerAlignment",
  "linkAlignment",
  "layout",
  "aspectRatio",
  "objectFit",
  "contentType",
  "direction",
  "itemBorderStyle",
  "verticalPadding",
]);

/**
 * The page builder fills a setting a block lacks from its default, and its
 * defaults are sample copy ("Read the docs", sample cards). A moved block
 * has an explicit blank for each of those v0 didn't set, so nothing the
 * school didn't write shows up on its pages.
 */
export function blankSampleCopy(blockName: string): JsonRecord {
  const defaults = (blockDefaults as Record<string, JsonRecord | undefined>)[blockName] ?? {};
  const out: JsonRecord = {};
  for (const [key, value] of Object.entries(defaults)) {
    if (STYLE_SETTINGS.has(key)) continue;
    if (typeof value === "string" && value) out[key] = "";
    else if (Array.isArray(value) && value.length > 0) out[key] = [];
    else if (isDoc(value)) out[key] = { type: "doc", content: [] };
  }
  return out;
}

function pick(settings: JsonRecord, keys: readonly string[]): JsonRecord {
  const out: JsonRecord = {};
  for (const key of keys) {
    const value = settings[key];
    if (value !== undefined && value !== null && value !== "") out[key] = value;
  }
  return out;
}

function alignment(value: unknown, fallback?: string): string | undefined {
  return ALIGNMENTS.has(value as string) ? (value as string) : fallback;
}

type Context = {
  kind: PageKind;
  productKind: "course" | "download" | null;
  /** Catalogs a v0 file, giving the reference 1.0 stores. Null when unusable. */
  media: (value: unknown) => Promise<JsonRecord | null>;
  warn: (code: PageImportWarning["code"], details?: PageImportWarning["details"]) => void;
  clock: Clock;
  /** The school's published products, by v0 course ID, as grid cards. */
  productCards: Map<string, JsonRecord>;
};

/** A v0 block as 1.0 blocks: usually one, none when 1.0 has no match. */
async function convertBlock(raw: JsonRecord, context: Context): Promise<WebsiteWidgetRow[]> {
  const name = stringValue(raw.name) ?? "";
  const widgetId = stringValue(raw.widgetId) ?? uuidv7(context.clock);
  const settings = asRecord(raw.settings) ?? {};
  const block = (blockName: string, blockSettings: JsonRecord, id = widgetId): WebsiteWidgetRow => ({
    widgetId: id,
    name: blockName,
    deletable: true,
    moveable: true,
    shared: false,
    settings: { ...blankSampleCopy(blockName), ...sectionSettings(settings), ...blockSettings },
  });
  const withMedia = async (out: JsonRecord, key = "media") => {
    const ref = await context.media(settings[key]);
    if (ref) out[key] = ref;
    return out;
  };
  const background = async (): Promise<JsonRecord> => {
    const value = asRecord(settings.background);
    if (!value || typeof value.type !== "string") return {};
    const out: JsonRecord = { ...value };
    delete out._id;
    if (value.media !== undefined) {
      const ref = await context.media(value.media);
      if (ref) out.media = ref;
      else delete out.media;
    }
    return { background: out };
  };

  switch (name) {
    case "rich-text":
      return [block("rich-text", { ...pick(settings, ["text"]), alignment: alignment(settings.alignment, "left") })];
    case "hero":
      return [
        block("hero", {
          ...pick(settings, [
            "title",
            "description",
            "buttonCaption",
            "buttonAction",
            "secondaryButtonCaption",
            "secondaryButtonAction",
            "youtubeLink",
            "mediaRadius",
          ]),
          ...(["left", "right", "top", "bottom", "center"].includes(settings.alignment as string)
            ? { alignment: settings.alignment }
            : {}),
          ...(alignment(settings.contentAlignment) ? { contentAlignment: settings.contentAlignment } : {}),
          ...(settings.layout === "card" || settings.layout === "normal" ? { layout: settings.layout } : {}),
          ...(await withMedia({})),
          ...(await background()),
        }),
      ];
    case "media":
      return [
        block("media", {
          ...pick(settings, ["youtubeLink", "mediaRadius", "aspectRatio", "objectFit", "hasBorder", "playVideoInModal"]),
          ...(await withMedia({})),
        }),
      ];
    case "embed":
      return [block("embed", pick(settings, ["contentType", "content", "aspectRatio", "height"]))];
    case "grid": {
      const items = [];
      for (const value of Array.isArray(settings.items) ? settings.items : []) {
        const item = asRecord(value);
        if (!item) continue;
        const media = await context.media(item.media);
        items.push({
          ...(stringValue(item.id) ? { id: item.id } : {}),
          title: stringValue(item.title) ?? "",
          ...(item.description ? { description: docText(item.description) } : {}),
          ...pick(item, ["buttonCaption", "buttonAction"]),
          ...(media ? { media } : {}),
          ...(item.mediaAlignment === "top" || item.mediaAlignment === "bottom" ? { mediaAlignment: item.mediaAlignment } : {}),
        });
      }
      const columns = Number(settings.columns);
      return [
        block("grid", {
          ...pick(settings, ["title", "description", "buttonCaption", "buttonAction"]),
          ...(alignment(settings.headerAlignment) ? { headerAlignment: settings.headerAlignment } : {}),
          ...(Number.isFinite(columns) ? { columns: columns <= 2 ? 2 : 3 } : {}),
          items,
        }),
      ];
    }
    case "faq": {
      const items = (Array.isArray(settings.items) ? settings.items : []).flatMap((value, index) => {
        const item = asRecord(value);
        return item
          ? [{ id: stringValue(item.id) ?? `${widgetId}-${index}`, question: stringValue(item.title) ?? "", answer: docText(item.description) }]
          : [];
      });
      const faq = block("faq", {
        ...pick(settings, ["title"]),
        ...(alignment(settings.headerAlignment) ? { headerAlignment: settings.headerAlignment } : {}),
        items,
      });
      // 1.0's FAQ has no introduction; it goes in a text block above.
      return docText(settings.description).trim()
        ? [block("rich-text", { text: settings.description, alignment: alignment(settings.headerAlignment, "left") }, `${widgetId}-intro`), faq]
        : [faq];
    }
    case "pricing": {
      const tiers = (Array.isArray(settings.items) ? settings.items : []).flatMap((value) => {
        const item = asRecord(value);
        if (!item) return [];
        const action = asRecord(item.action) ?? {};
        return [
          {
            name: stringValue(item.title) ?? "",
            price: stringValue(item.price) ?? "",
            ...(stringValue(item.priceYearly) ? { priceYearly: item.priceYearly } : {}),
            description: docText(item.description),
            features: (typeof item.features === "string" ? item.features : "")
              .split(",")
              .map((feature) => feature.trim())
              .filter(Boolean),
            ...(stringValue(action.label) ? { buttonCaption: action.label } : {}),
            ...(stringValue(action.href) ? { buttonAction: action.href } : {}),
            ...(stringValue(action.yearlyHref) ? { buttonActionYearly: action.yearlyHref } : {}),
            highlighted: item.primary === true,
          },
        ];
      });
      return [
        block("pricing", {
          ...pick(settings, ["title", "description", "pricingSwitcher", "monthlyPriceCaption", "yearlyPriceCaption"]),
          ...(alignment(settings.headerAlignment) ? { headerAlignment: settings.headerAlignment } : {}),
          tiers,
        }),
      ];
    }
    case "marquee": {
      const scroll = asRecord(settings.scrollEffect) ?? {};
      const style = asRecord(settings.itemStyle) ?? {};
      const fade = asRecord(settings.fadeEffect) ?? {};
      const items = (Array.isArray(settings.items) ? settings.items : []).flatMap((value, index) => {
        const item = asRecord(value);
        return item && stringValue(item.text)
          ? [{ id: `${widgetId}-${index}`, text: item.text, ...(stringValue(item.href) ? { href: item.href } : {}) }]
          : [];
      });
      return [
        block("marquee", {
          items,
          ...(scroll.direction === "left" || scroll.direction === "right" ? { direction: scroll.direction } : {}),
          ...(typeof scroll.speed === "number" ? { speed: scroll.speed } : {}),
          ...(typeof scroll.pauseOnHover === "boolean" ? { pauseOnHover: scroll.pauseOnHover } : {}),
          ...(typeof fade.width === "number" ? { fadeWidth: fade.width } : {}),
          ...(typeof style.borderRadius === "number" ? { itemBorderRadius: style.borderRadius } : {}),
          ...(typeof style.borderWidth === "number" ? { itemBorderWidth: style.borderWidth } : {}),
          ...(typeof style.borderStyle === "string" ? { itemBorderStyle: style.borderStyle } : {}),
        }),
      ];
    }
    case "newsletter-signup":
      return [
        block("newsletter-signup", {
          ...pick(settings, ["title", "subtitle", "btnText"]),
          ...(alignment(settings.alignment) ? { alignment: settings.alignment } : {}),
        }),
      ];
    case "banner": {
      const textAlignment = alignment(settings.textAlignment);
      if (context.kind !== "site") {
        // On a product's or community's page, v0's banner is that resource.
        return [
          {
            ...block(context.kind === "product" ? "courselit-product" : "courselit-community", {
              ...pick(settings, ["title", "buttonCaption"]),
              ...(isDoc(settings.description) ? { description: settings.description } : {}),
              textPosition: settings.alignment === "right" ? "right" : "left",
              textAlignment: textAlignment ?? "left",
            }),
            deletable: false,
          },
        ];
      }
      if (stringValue(settings.buttonAction)) {
        return [
          block("banner", {
            ...pick(settings, ["title", "description", "buttonCaption", "buttonAction"]),
            ...(textAlignment ? { contentAlignment: textAlignment } : {}),
          }),
        ];
      }
      // Without a link, v0's banner on a site page collected emails.
      return [
        block("newsletter-signup", {
          ...pick(settings, ["title"]),
          ...(docText(settings.description).trim() ? { subtitle: docText(settings.description) } : {}),
          ...(stringValue(settings.buttonCaption) ? { btnText: settings.buttonCaption } : {}),
          ...(textAlignment ? { alignment: textAlignment } : {}),
        }),
      ];
    }
    case "content":
      // v0's content block lists the page's course.
      if (context.kind === "product" && context.productKind === "course") {
        return [
          {
            ...block("courselit-product-curriculum", {
              ...pick(settings, ["title", "openByDefault"]),
              headerAlignment: alignment(settings.headerAlignment, "center"),
            }),
            deletable: false,
          },
        ];
      }
      if (docText(settings.description).trim()) {
        return [
          block("content", {
            ...pick(settings, ["title"]),
            body: settings.description,
            ...(alignment(settings.headerAlignment) ? { headerAlignment: settings.headerAlignment } : {}),
          }),
        ];
      }
      context.warn("block_dropped", { block: name });
      return [];
    case "featured": {
      // v0 listed the products it named. 1.0's offers block lists every
      // offer and only on the home page, so they become a grid of cards.
      const items = (Array.isArray(settings.products) ? settings.products : []).flatMap((id) => {
        const card = typeof id === "string" ? context.productCards.get(id) : undefined;
        return card ? [card] : [];
      });
      context.warn("featured_products_adapted");
      if (items.length === 0) return [];
      return [
        block("grid", {
          ...pick(settings, ["title", "description"]),
          ...(alignment(settings.headerAlignment) ? { headerAlignment: settings.headerAlignment } : {}),
          columns: 3,
          items,
        }),
      ];
    }
    default:
      context.warn("block_dropped", { block: name || null });
      return [];
  }
}

/** v0's shared header as 1.0's: its links stay, a button link a button. */
function convertHeader(raw: unknown): WebsiteWidgetRow {
  const fallback = DEFAULT_SHARED_WIDGETS.header;
  const settings = asRecord(asRecord(raw)?.settings);
  if (!settings) return fallback;
  const links = (Array.isArray(settings.links) ? settings.links : []).flatMap((value, index) => {
    const link = asRecord(value);
    const label = stringValue(link?.label);
    const href = stringValue(link?.href);
    return link && label && href
      ? [{ id: stringValue(link.id) ?? `v0-header-${index}`, label, href, ...(link.isButton === true ? { isButton: true } : {}) }]
      : [];
  });
  // v0's header had no call to action (1.0's points at the community), and
  // the sign-in button is built in. Blank, so the page builder's sample
  // button doesn't fill in.
  return {
    ...fallback,
    settings: {
      ...fallback.settings,
      ctaLabel: "",
      ctaHref: "",
      links,
      ...(alignment(settings.linkAlignment) ? { linkAlignment: settings.linkAlignment } : {}),
      ...(settings.layout === "floating" || settings.layout === "fixed" ? { layout: settings.layout } : {}),
      ...(typeof settings.backdropBlur === "boolean" ? { backdropBlur: settings.backdropBlur } : {}),
      ...pick(settings, ["githubRepo", "showGithubStars"]),
    },
  };
}

/** v0's shared footer as 1.0's: its sections become columns. */
function convertFooter(raw: unknown): WebsiteWidgetRow {
  const fallback = DEFAULT_SHARED_WIDGETS.footer;
  const settings = asRecord(asRecord(raw)?.settings);
  if (!settings) return fallback;
  const columns = (Array.isArray(settings.sections) ? settings.sections : []).flatMap((value, index) => {
    const section = asRecord(value);
    if (!section) return [];
    const links = (Array.isArray(section.links) ? section.links : []).flatMap((item, linkIndex) => {
      const link = asRecord(item);
      const label = stringValue(link?.label);
      const href = stringValue(link?.href);
      return link && label && href
        ? [{ id: stringValue(link.id) ?? `v0-footer-${index}-${linkIndex}`, label, href }]
        : [];
    });
    return [{ id: stringValue(section.id) ?? `v0-footer-${index}`, title: stringValue(section.name) ?? "", links }];
  });
  const socials = asRecord(settings.socials);
  const keptSocials = socials
    ? Object.fromEntries(Object.entries(socials).filter(([key, url]) => key !== "_id" && stringValue(url)))
    : {};
  return {
    ...fallback,
    settings: {
      ...(fallback.settings ?? {}),
      columns,
      ...(Object.keys(keptSocials).length > 0 ? { socials: keptSocials } : {}),
    },
  };
}

/** A theme 1.0 can render: v0's format, with both colour modes. */
function themeStyle(value: unknown): JsonRecord | null {
  const theme = asRecord(value);
  const colors = asRecord(theme?.colors);
  if (!theme || !asRecord(colors?.light) || !asRecord(colors?.dark) || !asRecord(theme.typography)) return null;
  const strip = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(strip);
    const record = asRecord(node);
    if (!record) return node;
    return Object.fromEntries(Object.entries(record).filter(([key]) => key !== "_id").map(([key, item]) => [key, strip(item)]));
  };
  return strip(theme) as JsonRecord;
}

function persistableCounts(counts: PageImportCounts, rejectionByCode: Record<string, number>): Record<string, number> {
  return {
    ...counts,
    ...Object.fromEntries(Object.entries(rejectionByCode).map(([code, count]) => [`rejected_${code}`, count])),
  };
}

export async function importLegacyPages(
  db: AppDb,
  input: {
    schoolId: string;
    /** The v0 school's subdomain, its MediaLit group. */
    group: string;
    /** Who the files are recorded as uploaded by: the owner. */
    createdBy: string | null;
    /** v0's `domains` document: its shared widgets and theme. */
    domain: unknown;
    pages: readonly unknown[];
    themes: readonly unknown[];
    clock: Clock;
    mode?: "dry_run" | "apply";
    sourceSystem?: string;
  },
): Promise<PageImportResult> {
  const now = input.clock.now();
  const mode = input.mode ?? "dry_run";
  const sourceSystem = input.sourceSystem ?? SOURCE_SYSTEM;
  const runId = uuidv7(input.clock);
  const counts: PageImportCounts = {
    seen: input.pages.length + input.themes.length,
    ready: 0,
    imported: 0,
    alreadyMapped: 0,
    rejected: 0,
    pages: 0,
    salesPages: 0,
    standardSalesPages: 0,
    pagesSkipped: 0,
    blocks: 0,
    blocksDropped: 0,
    linksRewritten: 0,
    themes: 0,
  };
  const rejectionByCode: Record<string, number> = {};
  const rejections: PageImportRejection[] = [];
  const warnings: PageImportWarning[] = [];
  const { schoolId } = input;

  await db.insert(schema.migrationRuns).values({
    id: runId,
    sourceSystem,
    scope: "pages",
    mode,
    status: "running",
    counts: persistableCounts(counts, rejectionByCode),
    startedAt: now,
  });

  const reject = (collection: string, sourceId: string | null, code: PageImportRejection["code"]) => {
    rejections.push({ sourceCollection: collection, sourceId, code });
    counts.rejected += 1;
    rejectionByCode[code] = (rejectionByCode[code] ?? 0) + 1;
  };
  const mapping = async (collection: string, sourceId: string, targetTable: string) => {
    const [row] = await db
      .select({ targetId: schema.migrationMappings.targetId })
      .from(schema.migrationMappings)
      .where(
        and(
          eq(schema.migrationMappings.sourceSystem, sourceSystem),
          eq(schema.migrationMappings.sourceCollection, collection),
          eq(schema.migrationMappings.sourceId, sourceId),
          eq(schema.migrationMappings.targetTable, targetTable),
        ),
      )
      .limit(1);
    return row?.targetId ?? null;
  };
  const addMapping = (collection: string, sourceId: string, targetTable: string, targetId: string) =>
    db.insert(schema.migrationMappings).values({
      id: uuidv7(input.clock),
      sourceSystem,
      sourceCollection: collection,
      sourceId,
      targetTable,
      targetId,
      schoolId,
      runId,
      createdAt: now,
    });
  const media = async (value: unknown): Promise<JsonRecord | null> => {
    const file = parseV0Media(value);
    if (!file || file.accessPolicy !== "public") return null;
    if (mode !== "apply") return { url: file.url };
    const row = await catalogV0Media(db, { schoolId, group: input.group, media: file, createdBy: input.createdBy, clock: input.clock });
    return mediaRefFromCatalog(row) as JsonRecord;
  };
  // Set once every site page's 1.0 address is known.
  let rewriteLinks = <T>(node: T): T => node;
  const layoutOf = async (raw: unknown, context: Omit<Context, "media">, pageSourceId: string): Promise<WebsiteWidgetRow[]> => {
    const body: WebsiteWidgetRow[] = [];
    for (const value of Array.isArray(raw) ? raw : []) {
      const widget = asRecord(value);
      const name = stringValue(widget?.name);
      if (!widget || name === "header" || name === "footer") continue;
      const converted = await convertBlock(widget, { ...context, media });
      if (converted.length === 0) counts.blocksDropped += 1;
      counts.blocks += converted.length;
      body.push(...converted.map((widget) => rewriteLinks(widget)));
    }
    return [
      // Stable IDs, so the draft and the published layout match.
      { widgetId: `${pageSourceId}-header`, name: "header", deletable: false, moveable: false, shared: true },
      ...body,
      { widgetId: `${pageSourceId}-footer`, name: "footer", deletable: false, moveable: false, shared: true },
    ];
  };
  const hasBody = (layout: unknown) =>
    Array.isArray(layout) && layout.some((widget) => !["header", "footer"].includes(stringValue(asRecord(widget)?.name) ?? ""));

  try {
    const domain = asRecord(input.domain) ?? {};

    // Themes: every custom theme, and the one the school used.
    let themeId: string | null = null;
    const activeTheme = stringValue(domain.themeId);
    for (const raw of input.themes) {
      const record = asRecord(raw);
      const sourceId = idValue(record?._id) ?? stringValue(record?.themeId);
      if (!record || !sourceId) {
        reject(THEMES, sourceId, record ? "invalid_id" : "invalid_record");
        continue;
      }
      const existing = await mapping(THEMES, sourceId, "websiteThemes");
      if (existing) {
        counts.alreadyMapped += 1;
        continue;
      }
      const style = themeStyle(record.theme);
      if (!style) {
        reject(THEMES, sourceId, "theme_invalid");
        continue;
      }
      counts.ready += 1;
      if (mode !== "apply") continue;
      const id = uuidv7(input.clock);
      const publicId = createPublicId(WEBSITE_THEME_PUBLIC_ID_PREFIX, input.clock);
      await db.insert(schema.websiteThemes).values({
        id,
        publicId,
        schoolId,
        name: stringValue(record.name) ?? "Theme",
        style,
        createdAt: dateValue(record.createdAt) ?? now,
        updatedAt: dateValue(record.updatedAt) ?? now,
      });
      await addMapping(THEMES, sourceId, "websiteThemes", id);
      if (activeTheme && stringValue(record.themeId) === activeTheme) themeId = publicId;
      counts.themes += 1;
      counts.imported += 1;
    }
    if (activeTheme && !themeId && BUILT_IN_THEMES.has(activeTheme)) themeId = activeTheme;
    if (activeTheme && !themeId) warnings.push({ sourceId: activeTheme, code: "theme_not_found" });

    // Where each v0 site page lives in 1.0. v0 served them at `/p/<id>`,
    // which 1.0 keeps for sales pages, so links to them follow the page.
    const plannedSlugs = new Map<string, string>();
    // 1.0 has the home, terms and privacy pages whether or not v0 did.
    const sitePaths = new Map<string, string>(Object.entries(SYSTEM_PAGES).map(([id, slug]) => [id, `/${slug}`]));
    const reserved = new Set<string>();
    for (const raw of input.pages) {
      const record = asRecord(raw);
      const sourceId = idValue(record?._id) ?? stringValue(record?.pageId);
      if (!record || !sourceId || record.deleted === true || stringValue(record.type) !== "site") continue;
      const pageId = stringValue(record.pageId) ?? "";
      const system = SYSTEM_PAGES[pageId];
      if (system !== undefined) {
        sitePaths.set(pageId, `/${system}`);
        continue;
      }
      const mapped = await mapping(PAGES, sourceId, "websitePages");
      if (mapped) {
        const [row] = await db.select({ slug: schema.websitePages.slug }).from(schema.websitePages).where(eq(schema.websitePages.id, mapped)).limit(1);
        if (row && pageId) sitePaths.set(pageId, `/${row.slug}`);
        continue;
      }
      if (plannedSlugs.has(sourceId)) continue;
      const base = slugify(pageId) || slugify(stringValue(record.name) ?? "") || "page";
      const slug = await uniqueSlug(base, async (candidate) => reserved.has(candidate) || (await pageSlugTaken(db, schoolId, candidate)));
      reserved.add(slug);
      plannedSlugs.set(sourceId, slug);
      if (pageId) sitePaths.set(pageId, `/${slug}`);
    }
    const ownHosts = [stringValue(domain.customDomain), stringValue(domain.name) ? `${stringValue(domain.name)}.courselit.app` : null]
      .filter((host): host is string => Boolean(host))
      .map((host) => host.toLowerCase());
    const rewriteHref = (value: string): string => {
      let path = value.trim();
      const absolute = /^https?:\/\/([^/?#]+)(.*)$/i.exec(path);
      if (absolute) {
        if (!ownHosts.includes(absolute[1]!.toLowerCase())) return value;
        path = absolute[2] || "/";
      }
      const match = /^\/p\/([^/?#]+)\/?([?#].*)?$/.exec(path);
      if (!match) return value;
      let pageId = match[1]!;
      try {
        pageId = decodeURIComponent(pageId);
      } catch {
        return value;
      }
      const target = sitePaths.get(pageId);
      if (!target) return value;
      counts.linksRewritten += 1;
      return `${target}${match[2] ?? ""}`;
    };
    rewriteLinks = <T>(node: T): T => {
      if (typeof node === "string") return rewriteHref(node) as T;
      if (Array.isArray(node)) return node.map((item) => rewriteLinks(item)) as T;
      const record = asRecord(node);
      return record ? (Object.fromEntries(Object.entries(record).map(([key, value]) => [key, rewriteLinks(value)])) as T) : node;
    };

    // Menus: the shared header and footer.
    const shared = asRecord(domain.sharedWidgets);
    const draftShared = asRecord(domain.draftSharedWidgets) ?? shared;
    const sharedWidgets: SharedWidgetsRow = rewriteLinks({ header: convertHeader(shared?.header), footer: convertFooter(shared?.footer) });
    const draftSharedWidgets: SharedWidgetsRow = rewriteLinks({ header: convertHeader(draftShared?.header), footer: convertFooter(draftShared?.footer) });
    if (mode === "apply") {
      await db
        .update(schema.websiteSettings)
        .set({ sharedWidgets, draftSharedWidgets, ...(themeId ? { themeId } : {}), updatedAt: now })
        .where(eq(schema.websiteSettings.schoolId, schoolId));
      await syncMediaReferencesForContent(
        db,
        {
          schoolId,
          resourceType: "school_branding",
          resourceInternalId: schoolId,
          resourcePublicId: schoolId,
          values: [sharedWidgets, draftSharedWidgets],
        },
        input.clock,
      );
    }

    const products = await db
      .select({ id: schema.products.id, publicId: schema.products.publicId, title: schema.products.title, description: schema.products.description, slug: schema.products.slug, kind: schema.products.kind, status: schema.products.status, featuredImage: schema.products.featuredImage })
      .from(schema.products)
      .where(eq(schema.products.schoolId, schoolId));
    const communities = await db
      .select({ id: schema.communities.id, publicId: schema.communities.publicId, name: schema.communities.name, slug: schema.communities.slug })
      .from(schema.communities)
      .where(eq(schema.communities.schoolId, schoolId));
    const productByV0 = new Map(products.map((product) => [product.publicId, product]));
    const productCards = new Map<string, JsonRecord>();
    for (const product of products) {
      if (product.status !== "published") continue;
      let description = product.description;
      try {
        description = docText(JSON.parse(product.description));
      } catch {
        // Plain text already.
      }
      description = description.replace(/\s+/g, " ").trim();
      productCards.set(product.publicId, {
        id: `product-${product.publicId}`,
        title: product.title,
        ...(description ? { description: description.length > 200 ? `${description.slice(0, 197)}...` : description } : {}),
        ...(product.featuredImage ? { media: product.featuredImage } : {}),
        buttonCaption: "Learn more",
        buttonAction: `/p/${product.slug}`,
      });
    }

    // A sales page for each product and community, as 1.0 makes them.
    const salesPage = async (resource: { type: "product" | "community"; id: string; publicId: string; name: string; description: string; slug: string; kind?: "course" | "download" }) => {
      const ownerColumn = resource.type === "product" ? schema.websitePages.productId : schema.websitePages.communityId;
      const [existing] = await db.select().from(schema.websitePages).where(eq(ownerColumn, resource.id)).limit(1);
      if (existing) return existing;
      if (await pageSlugTaken(db, schoolId, resource.slug)) {
        // A page of the same address is there already; 1.0 can't have both.
        const [page] = await db
          .select({ productId: schema.websitePages.productId, communityId: schema.websitePages.communityId })
          .from(schema.websitePages)
          .where(and(eq(schema.websitePages.schoolId, schoolId), eq(schema.websitePages.slug, resource.slug)))
          .limit(1);
        if (page && !page.productId && !page.communityId) {
          warnings.push({ sourceId: resource.publicId, code: "sales_page_slug_taken" });
          return null;
        }
      }
      if (mode !== "apply") return null;
      await ensureSalesPage(
        db,
        {
          schoolId,
          resourceType: resource.type,
          resourceId: resource.id,
          resourcePublicId: resource.publicId,
          name: resource.name,
          description: resource.description,
          slug: resource.slug,
          ...(resource.kind ? { productKind: resource.kind } : {}),
        },
        input.clock,
      );
      const [created] = await db.select().from(schema.websitePages).where(eq(ownerColumn, resource.id)).limit(1);
      return created ?? null;
    };

    const withV0Page = new Set<string>();
    const seenIds = new Set<string>();
    for (const raw of input.pages) {
      const record = asRecord(raw);
      const sourceId = idValue(record?._id) ?? stringValue(record?.pageId);
      if (!record || !sourceId) {
        reject(PAGES, sourceId, record ? "invalid_id" : "invalid_record");
        continue;
      }
      if (seenIds.has(sourceId)) {
        reject(PAGES, sourceId, "duplicate_source_id");
        continue;
      }
      seenIds.add(sourceId);
      if (record.deleted === true) continue;
      if (await mapping(PAGES, sourceId, "websitePages")) {
        counts.alreadyMapped += 1;
        continue;
      }
      const type = stringValue(record.type);
      const pageId = stringValue(record.pageId) ?? "";
      const entityId = stringValue(record.entityId);
      const warn = (code: PageImportWarning["code"], details?: PageImportWarning["details"]) =>
        warnings.push({ sourceId, code, ...(details ? { details } : {}) });

      let kind: PageKind;
      let target: typeof schema.websitePages.$inferSelect | null = null;
      let productKind: "course" | "download" | null = null;
      let slug: string | null = null;
      if (type === "site") {
        kind = "site";
      } else if (type === "product" && entityId && productByV0.has(entityId)) {
        kind = "product";
        const product = productByV0.get(entityId)!;
        productKind = product.kind;
        withV0Page.add(product.id);
        target = await salesPage({ type: "product", id: product.id, publicId: product.publicId, name: product.title, description: product.description, slug: product.slug, kind: product.kind });
        if (!target && mode === "apply") {
          counts.pagesSkipped += 1;
          continue;
        }
      } else if (type === "community" && entityId) {
        const communityId = await mapping("communities", entityId, "communities");
        const community = communities.find((row) => row.id === communityId);
        if (!community) {
          counts.pagesSkipped += 1;
          continue;
        }
        // Merged communities share the first one's page.
        if (community.publicId !== entityId || withV0Page.has(community.id)) {
          warn("community_page_merged");
          counts.pagesSkipped += 1;
          continue;
        }
        kind = "community";
        withV0Page.add(community.id);
        target = await salesPage({ type: "community", id: community.id, publicId: community.publicId, name: community.name, description: "", slug: community.slug });
        if (!target && mode === "apply") {
          counts.pagesSkipped += 1;
          continue;
        }
      } else {
        // v0's blog listing, and pages of blog posts or removed products.
        counts.pagesSkipped += 1;
        continue;
      }

      const context = { kind, productKind, warn, clock: input.clock, productCards };
      const layout = await layoutOf(record.layout, context, sourceId);
      const draftLayout =
        Array.isArray(record.draftLayout) && hasBody(record.draftLayout) && JSON.stringify(record.draftLayout) !== JSON.stringify(record.layout)
          ? await layoutOf(record.draftLayout, context, sourceId)
          : layout;

      if (kind === "site") {
        const system = SYSTEM_PAGES[pageId];
        if (system !== undefined) {
          // A v0 system page with nothing on it keeps 1.0's starter.
          if (!hasBody(record.layout)) {
            counts.pagesSkipped += 1;
            continue;
          }
          [target] = await db
            .select()
            .from(schema.websitePages)
            .where(and(eq(schema.websitePages.schoolId, schoolId), eq(schema.websitePages.slug, system)))
            .limit(1);
        }
        if (!target) {
          slug = plannedSlugs.get(sourceId) ?? null;
          if (!slug) {
            counts.pagesSkipped += 1;
            continue;
          }
          if (slug !== pageId) warn("page_slug_changed", { from: pageId, to: slug });
        }
      }

      counts.ready += 1;
      if (mode !== "apply") continue;

      const social = await media(record.socialImage);
      const draftSocial = record.draftSocialImage === undefined ? social : await media(record.draftSocialImage);
      const content = {
        layout,
        draftLayout,
        title: stringValue(record.title) ?? target?.title ?? null,
        description: stringValue(record.description) ?? target?.description ?? null,
        socialImage: (social as never) ?? null,
        robotsAllowed: record.robotsAllowed !== false,
        draftTitle: stringValue(record.draftTitle) ?? stringValue(record.title) ?? target?.draftTitle ?? null,
        draftDescription: stringValue(record.draftDescription) ?? stringValue(record.description) ?? target?.draftDescription ?? null,
        draftSocialImage: (draftSocial as never) ?? null,
        draftRobotsAllowed: typeof record.draftRobotsAllowed === "boolean" ? record.draftRobotsAllowed : record.robotsAllowed !== false,
        publishedAt: target?.publishedAt ?? dateValue(record.updatedAt) ?? now,
        updatedAt: now,
      };
      let pageRow: typeof schema.websitePages.$inferSelect;
      if (target) {
        [pageRow] = await db.update(schema.websitePages).set(content).where(eq(schema.websitePages.id, target.id)).returning() as [typeof schema.websitePages.$inferSelect];
        if (kind === "product" || kind === "community") counts.salesPages += 1;
        else counts.pages += 1;
      } else {
        [pageRow] = await db
          .insert(schema.websitePages)
          .values({
            id: uuidv7(input.clock),
            publicId: createPublicId(WEBSITE_PAGE_PUBLIC_ID_PREFIX, input.clock),
            schoolId,
            name: stringValue(record.name) ?? pageId,
            slug: slug!,
            deletable: record.deleteable !== false,
            ...content,
            createdAt: dateValue(record.createdAt) ?? now,
          })
          .returning() as [typeof schema.websitePages.$inferSelect];
        counts.pages += 1;
      }
      await syncMediaReferencesForContent(
        db,
        {
          schoolId,
          resourceType: "website_page",
          resourceInternalId: pageRow.id,
          resourcePublicId: pageRow.publicId,
          values: [pageRow.layout, pageRow.draftLayout, pageRow.socialImage, pageRow.draftSocialImage],
        },
        input.clock,
      );
      await addMapping(PAGES, sourceId, "websitePages", pageRow.id);
      counts.imported += 1;
    }

    // Products and communities v0 had no page for get 1.0's standard one.
    for (const product of products) {
      if (withV0Page.has(product.id)) continue;
      const created = await salesPage({ type: "product", id: product.id, publicId: product.publicId, name: product.title, description: product.description, slug: product.slug, kind: product.kind });
      if (created || mode !== "apply") counts.standardSalesPages += 1;
    }
    for (const community of communities) {
      if (withV0Page.has(community.id)) continue;
      const created = await salesPage({ type: "community", id: community.id, publicId: community.publicId, name: community.name, description: "", slug: community.slug });
      if (created || mode !== "apply") counts.standardSalesPages += 1;
    }

    if (rejections.length > 0) {
      await db.insert(schema.migrationRejections).values(
        rejections.map((item) => ({
          id: uuidv7(input.clock),
          runId,
          sourceSystem,
          sourceCollection: item.sourceCollection,
          sourceId: item.sourceId,
          code: item.code,
          details: item.details ?? {},
          createdAt: now,
        })),
      );
    }
    await db
      .update(schema.migrationRuns)
      .set({ status: "succeeded", counts: persistableCounts(counts, rejectionByCode), completedAt: input.clock.now() })
      .where(eq(schema.migrationRuns.id, runId));
  } catch (error) {
    await db
      .update(schema.migrationRuns)
      .set({
        status: "failed",
        counts: persistableCounts(counts, rejectionByCode),
        errorCode: error instanceof Error ? error.name : "unknown_error",
        completedAt: input.clock.now(),
      })
      .where(eq(schema.migrationRuns.id, runId));
    throw error;
  }

  return { runId, sourceSystem, mode, status: "succeeded", counts, rejectionByCode, rejections, warnings };
}
