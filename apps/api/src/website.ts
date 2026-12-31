import {
  type Clock,
  createPlatformError,
  createPublicId,
  type PlatformError,
  uuidv7,
} from "@codelitdev/platform";
import { contentVersionConflict } from "./content-version.js";
import { isUniqueViolation } from "./db/unique-violation.js";
import { type MediaRef, SCHOOL_BRANDING_IMAGE_MAX_BYTES } from "@courselit/api-contract";
import { slugify } from "@courselit/api-contract/slugs";
import { isPageBlockName } from "@courselit/api-contract/page-blocks";
import { blockDefaults } from "@frontlit/page-builder/schema";
import { and, desc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { SharedWidgetsRow, WebsiteWidgetRow } from "./db/schema/index.js";
import { privacyPolicyDoc, termsOfServiceDoc } from "./legal-templates.js";
import {
  deleteUnreferencedMedia,
  type MediaLitClient,
  normalizeMediaRef,
  syncMediaReferencesForContent,
} from "./media.js";
import { withFreshRefs } from "./media-links.js";
import { privateArtworkRefusal } from "./public-artwork.js";
import { withoutSampleCopy } from "./page-block-copy.js";
import type { AppDb } from "./types.js";

type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

export const WEBSITE_PAGE_PUBLIC_ID_PREFIX = "pg";
export const WEBSITE_THEME_PUBLIC_ID_PREFIX = "thm";
export const BLOG_POST_PUBLIC_ID_PREFIX = "blg";

const SHARED_WIDGET_NAMES = ["header", "footer"] as const;
type SharedWidgetName = (typeof SHARED_WIDGET_NAMES)[number];

/** Themes bundled with the page builder; custom themes use their public id. */
const BUILT_IN_THEME_IDS = new Set([
  "classic",
  "studio",
  "midnight",
  "editorial",
  "neobrutalism",
  "terminal",
]);

/**
 * Top-level storefront routes, which win over a page at the same address. A test
 * checks this list against the routes in apps/storefront/app/schools/[schoolId].
 */
export const RESERVED_PAGE_SLUGS: ReadonlySet<string> = new Set([
  "blog",
  "products",
  "communities",
  "join",
  "login",
  "logout",
  "checkout",
  "dashboard",
  "course",
  "p",
  "product",
  "events",
  "certificates",
  "newsletter",
  "unsubscribe",
  "auth",
  "api",
  "schools",
  "agent-markdown",
  "pwa-icon",
  "pwa-offline",
]);

const EMPTY_RICH_TEXT = { type: "doc", content: [] } as const;

export type WebsiteContentStatus = "draft" | "published" | "published_with_changes";

// ---------------------------------------------------------------------------
// Default content
// ---------------------------------------------------------------------------

const bodyWidget = (
  widgetId: string,
  name: string,
  settings: Record<string, unknown> = {},
): WebsiteWidgetRow => ({
  widgetId,
  name,
  deletable: true,
  moveable: true,
  shared: false,
  settings,
});

export const DEFAULT_SHARED_WIDGETS: SharedWidgetsRow = {
  header: {
    widgetId: "shared-header",
    name: "header",
    deletable: false,
    moveable: false,
    shared: true,
    settings: {
      // Without an explicit padding the header inherits the theme's
      // section padding and renders much taller than a nav bar.
      verticalPadding: "py-4",
      // Logo and name come from the school's branding at render time.
      ctaLabel: "Join",
      ctaHref: "/join",
      links: [
        { id: "courselit-header-products", label: "Products", href: "/products" },
        { id: "courselit-header-blog", label: "Blog", href: "/blog" },
      ],
    },
  },
  footer: {
    widgetId: "shared-footer",
    name: "footer",
    deletable: false,
    moveable: false,
    shared: true,
    settings: {
      // Name, tagline and copyright come from the school at render time.
      columns: [
        {
          id: "courselit-footer-resources",
          title: "Resources",
          links: [{ id: "courselit-footer-blog", label: "Blog", href: "/blog" }],
        },
        {
          id: "courselit-footer-legal",
          title: "Legal",
          links: [
            { id: "courselit-footer-terms", label: "Terms of use", href: "/terms" },
            {
              id: "courselit-footer-privacy",
              label: "Privacy policy",
              href: "/privacy",
            },
          ],
        },
      ],
    },
  },
};

/** Data-driven blocks only: the storefront fills them from the school's name,
 * tagline, logo and published offers, and each one hides itself when it has
 * nothing to show. No copy is baked in here. */
export const HOME_PAGE_TEMPLATE: readonly WebsiteWidgetRow[] = [
  bodyWidget("courselit-home-hero", "courselit-home-hero"),
  bodyWidget("courselit-home-offers", "courselit-home-offers"),
  bodyWidget("courselit-home-newsletter", "newsletter-signup", {
    btnText: "Subscribe",
    alignment: "left",
  }),
];

/** System pages every school starts with. Their slugs are fixed. The legal
 * pages start as unpublished drafts holding starter text that names the
 * school; the site links to them only once the school publishes them. */
function systemPages(schoolName: string | null | undefined): ReadonlyArray<{
  slug: string;
  name: string;
  title: string;
  body: readonly WebsiteWidgetRow[];
  published: boolean;
}> {
  return [
    { slug: "", name: "Homepage", title: "", body: HOME_PAGE_TEMPLATE, published: true },
    {
      slug: "terms",
      name: "Terms of use",
      title: "Terms of use",
      body: [
        bodyWidget("courselit-terms-text", "rich-text", {
          text: termsOfServiceDoc(schoolName),
          alignment: "left",
        }),
      ],
      published: false,
    },
    {
      slug: "privacy",
      name: "Privacy policy",
      title: "Privacy policy",
      body: [
        bodyWidget("courselit-privacy-text", "rich-text", {
          text: privacyPolicyDoc(schoolName),
          alignment: "left",
        }),
      ],
      published: false,
    },
  ];
}

// ---------------------------------------------------------------------------
// Layout helpers
// ---------------------------------------------------------------------------

function isSharedWidgetName(name: string): name is SharedWidgetName {
  return SHARED_WIDGET_NAMES.includes(name as SharedWidgetName);
}

function placeholder(name: SharedWidgetName, widgetId: string): WebsiteWidgetRow {
  return { widgetId, name, deletable: false, moveable: false, shared: true };
}

function pageLayout(
  clock: Clock,
  body: readonly WebsiteWidgetRow[] = [],
): WebsiteWidgetRow[] {
  return [
    placeholder("header", uuidv7(clock)),
    ...body.map((widget) => ({ ...widget })),
    placeholder("footer", uuidv7(clock)),
  ];
}

/** Canonicalizes a stored layout: exactly one header first and one footer
 * last. Existing placeholder ids are kept so builder selection is stable. */
function repairLayout(layout: WebsiteWidgetRow[]): WebsiteWidgetRow[] {
  const header = layout.find((widget) => widget.name === "header");
  const footer = layout.find((widget) => widget.name === "footer");
  return [
    placeholder("header", header?.widgetId ?? "header"),
    ...layout.filter((widget) => !isSharedWidgetName(widget.name)),
    placeholder("footer", footer?.widgetId ?? "footer"),
  ];
}

/** Fills header/footer placeholders from the school's shared widgets. */
function hydrateLayout(
  layout: WebsiteWidgetRow[],
  sharedWidgets: SharedWidgetsRow,
): WebsiteWidgetRow[] {
  return repairLayout(layout).map((widget) => {
    if (!isSharedWidgetName(widget.name)) return widget;
    const shared = sharedWidgets[widget.name];
    return {
      ...shared,
      widgetId: widget.widgetId,
      name: widget.name,
      deletable: false,
      moveable: false,
      shared: true,
      settings: shared.settings ?? {},
    };
  });
}

/** The first block that doesn't exist, unless the page already has it: a page
 * can hold a block name from an older version and must stay editable. */
function unknownBlock(layout: WebsiteWidgetRow[], page: PageRow): string | undefined {
  const onPage = new Set(
    [...page.layout, ...page.draftLayout].map((widget) => widget.name),
  );
  return layout.find(({ name }) => !isPageBlockName(name) && !onPage.has(name))?.name;
}

/** Splits a layout submitted by the builder into the page-local placeholder
 * layout and the school's shared header/footer settings. */
function splitSubmittedLayout(
  layout: WebsiteWidgetRow[],
  currentSharedWidgets: SharedWidgetsRow,
): Result<{ storedLayout: WebsiteWidgetRow[]; sharedWidgets: SharedWidgetsRow }> {
  const headers = layout.filter((widget) => widget.name === "header");
  const footers = layout.filter((widget) => widget.name === "footer");
  if (headers.length !== 1 || footers.length !== 1) {
    return invalid("page_requires_header_and_footer");
  }
  const header = headers[0]!;
  const footer = footers[0]!;
  return {
    ok: true,
    value: {
      storedLayout: [
        placeholder("header", header.widgetId),
        ...layout.filter((widget) => !isSharedWidgetName(widget.name)),
        placeholder("footer", footer.widgetId),
      ],
      sharedWidgets: {
        header: {
          ...currentSharedWidgets.header,
          name: "header",
          deletable: false,
          moveable: false,
          shared: true,
          settings: header.settings ?? {},
        },
        footer: {
          ...currentSharedWidgets.footer,
          name: "footer",
          deletable: false,
          moveable: false,
          shared: true,
          settings: footer.settings ?? {},
        },
      },
    },
  };
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

type SharedWidgetsSettings = Pick<
  typeof schema.websiteSettings.$inferSelect,
  "sharedWidgets" | "draftSharedWidgets"
>;

/** JSON with object keys sorted, so equal settings compare equal whatever
 * order they were saved in. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

/** Header/footer settings with the block's defaults filled in. The builder
 * saves defaults the stored settings leave out (opening the editor is
 * enough), and that alone must not count as a change. */
function sharedWidgetSettings(widgets: SharedWidgetsRow, name: "header" | "footer") {
  return stableJson({ ...blockDefaults[name], ...widgets[name]?.settings });
}

/** The draft header/footer differ from the live ones. They are shared by
 * every page and go live with any page's publish, so this is site-wide. */
function sharedWidgetsChanged(settings: SharedWidgetsSettings): boolean {
  return (["header", "footer"] as const).some(
    (name) =>
      sharedWidgetSettings(settings.sharedWidgets, name) !==
      sharedWidgetSettings(settings.draftSharedWidgets, name),
  );
}

/** A block as compared for changes: what it leaves out counts as the blank or
 * default the builder saves for it, so opening the editor isn't a change. */
function comparableWidget(widget: WebsiteWidgetRow): WebsiteWidgetRow {
  const complete = withoutSampleCopy(widget);
  const defaults = (blockDefaults as Record<string, Record<string, unknown> | undefined>)[
    widget.name
  ];
  return { ...complete, settings: { ...defaults, ...complete.settings } };
}

function draftLayoutChanged(
  before: WebsiteWidgetRow[],
  after: WebsiteWidgetRow[],
): boolean {
  return (
    stableJson(before.map(comparableWidget)) !== stableJson(after.map(comparableWidget))
  );
}

function draftSharedWidgetsChanged(
  before: SharedWidgetsRow,
  after: SharedWidgetsRow,
): boolean {
  return SHARED_WIDGET_NAMES.some((name) =>
    draftLayoutChanged([before[name]], [after[name]]),
  );
}

/** An image as compared for changes. A library image's links are renewed on
 * every read, so it is known by its media ID. */
function comparableImage(image: unknown) {
  const ref = normalizeMediaRef(image);
  if (!ref?.mediaId) return ref;
  const { url: _url, thumbnailUrl: _thumbnailUrl, ...rest } = ref;
  return rest;
}

type PageDraft = Pick<
  typeof schema.websitePages.$inferSelect,
  | "draftLayout"
  | "draftTitle"
  | "draftDescription"
  | "draftSocialImage"
  | "draftRobotsAllowed"
>;

function pageDraftChanged(before: PageDraft, after: PageDraft): boolean {
  return (
    draftLayoutChanged(before.draftLayout, after.draftLayout) ||
    (before.draftTitle ?? "") !== (after.draftTitle ?? "") ||
    (before.draftDescription ?? "") !== (after.draftDescription ?? "") ||
    stableJson(comparableImage(before.draftSocialImage)) !==
      stableJson(comparableImage(after.draftSocialImage)) ||
    (before.draftRobotsAllowed ?? null) !== (after.draftRobotsAllowed ?? null)
  );
}

type BlogDraft = Pick<
  typeof schema.blogPosts.$inferSelect,
  "draftTitle" | "draftContent" | "draftExcerpt" | "draftFeaturedImage" | "draftMeta"
>;

function blogDraftChanged(before: BlogDraft, after: BlogDraft): boolean {
  return (
    before.draftTitle !== after.draftTitle ||
    stableJson(before.draftContent) !== stableJson(after.draftContent) ||
    (before.draftExcerpt ?? "") !== (after.draftExcerpt ?? "") ||
    stableJson(comparableImage(before.draftFeaturedImage)) !==
      stableJson(comparableImage(after.draftFeaturedImage)) ||
    stableJson(before.draftMeta) !== stableJson(after.draftMeta)
  );
}

/** The version a write is based on; without one the write isn't checked. */
export type ContentVersionInput = { expectedContentVersion?: number };

function versionMismatch(
  input: ContentVersionInput,
  row: { contentVersion: number },
): { ok: false; error: PlatformError } | null {
  return input.expectedContentVersion !== undefined &&
    input.expectedContentVersion !== row.contentVersion
    ? contentVersionConflict(row.contentVersion)
    : null;
}

/** Draft/publish status is derived from the row, never stored. It covers
 * the page's own content; the shared header/footer are reported once for
 * the site (`sharedWidgetsHaveChanges`). */
export function derivePageStatus(
  page: typeof schema.websitePages.$inferSelect,
): WebsiteContentStatus {
  if (!page.publishedAt) return "draft";
  const hasChanges =
    !sameJson(page.layout, page.draftLayout) ||
    page.title !== page.draftTitle ||
    page.description !== page.draftDescription ||
    !sameJson(page.socialImage, page.draftSocialImage) ||
    (page.robotsAllowed ?? null) !== (page.draftRobotsAllowed ?? null);
  return hasChanges ? "published_with_changes" : "published";
}

export function deriveBlogStatus(
  post: typeof schema.blogPosts.$inferSelect,
): WebsiteContentStatus {
  if (!post.publishedAt) return "draft";
  const hasChanges =
    post.title !== post.draftTitle ||
    !sameJson(post.content, post.draftContent) ||
    post.excerpt !== post.draftExcerpt ||
    !sameJson(post.featuredImage, post.draftFeaturedImage) ||
    !sameJson(post.meta ?? {}, post.draftMeta ?? {});
  return hasChanges ? "published_with_changes" : "published";
}

function invalid(reason: string): { ok: false; error: PlatformError } {
  return {
    ok: false,
    error: createPlatformError("validation_failed", { safeDetails: { reason } }),
  };
}

function conflict(reason: string): { ok: false; error: PlatformError } {
  return {
    ok: false,
    error: createPlatformError("conflict", { safeDetails: { reason } }),
  };
}

function notFound(): { ok: false; error: PlatformError } {
  return { ok: false, error: createPlatformError("not_found") };
}

/** Pages, products, and communities share the storefront's top-level URL
 * space, so a page slug must not be used by any of them. */
export async function pageSlugTaken(
  db: AppDb,
  schoolId: string,
  slug: string,
  excludePageId?: string,
): Promise<boolean> {
  if (RESERVED_PAGE_SLUGS.has(slug)) return true;
  const [page, product, community] = await Promise.all([
    db
      .select({ id: schema.websitePages.id })
      .from(schema.websitePages)
      .where(
        and(
          eq(schema.websitePages.schoolId, schoolId),
          eq(schema.websitePages.slug, slug),
          ...(excludePageId ? [ne(schema.websitePages.id, excludePageId)] : []),
        ),
      )
      .limit(1),
    db
      .select({ id: schema.products.id })
      .from(schema.products)
      .where(and(eq(schema.products.schoolId, schoolId), eq(schema.products.slug, slug)))
      .limit(1),
    db
      .select({ id: schema.communities.id })
      .from(schema.communities)
      .where(
        and(eq(schema.communities.schoolId, schoolId), eq(schema.communities.slug, slug)),
      )
      .limit(1),
  ]);
  return page.length > 0 || product.length > 0 || community.length > 0;
}

export async function blogSlugTaken(
  db: AppDb,
  schoolId: string,
  slug: string,
  excludePostId?: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: schema.blogPosts.id })
    .from(schema.blogPosts)
    .where(
      and(
        eq(schema.blogPosts.schoolId, schoolId),
        eq(schema.blogPosts.slug, slug),
        ...(excludePostId ? [ne(schema.blogPosts.id, excludePostId)] : []),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function uniqueSlug(
  base: string,
  isTaken: (candidate: string) => Promise<boolean>,
): Promise<string> {
  let candidate = base;
  let attempt = 1;
  while (await isTaken(candidate)) {
    attempt += 1;
    candidate = `${base}-${attempt}`;
  }
  return candidate;
}

// ---------------------------------------------------------------------------
// Settings and shared widgets
// ---------------------------------------------------------------------------

async function loadSettings(
  db: AppDb,
  schoolId: string,
  clock: Clock,
): Promise<typeof schema.websiteSettings.$inferSelect> {
  const [existing] = await db
    .select()
    .from(schema.websiteSettings)
    .where(eq(schema.websiteSettings.schoolId, schoolId))
    .limit(1);
  if (existing) return existing;
  // Like main, the site title starts out as the school's name.
  const [school] = await db
    .select({ name: schema.schools.name })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  const now = clock.now();
  await db
    .insert(schema.websiteSettings)
    .values({
      schoolId,
      title: school?.name ?? null,
      sharedWidgets: DEFAULT_SHARED_WIDGETS,
      draftSharedWidgets: DEFAULT_SHARED_WIDGETS,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  const [created] = await db
    .select()
    .from(schema.websiteSettings)
    .where(eq(schema.websiteSettings.schoolId, schoolId))
    .limit(1);
  return created!;
}

/**
 * The school's settings, locked until the transaction ends. A page write that
 * touches the shared header/footer takes this lock before the page's own, so
 * two such writes run one after the other and can't deadlock.
 */
async function lockSettings(
  tx: AppDb,
  schoolId: string,
  clock: Clock,
): Promise<typeof schema.websiteSettings.$inferSelect> {
  await loadSettings(tx, schoolId, clock);
  const [settings] = await tx
    .select()
    .from(schema.websiteSettings)
    .where(eq(schema.websiteSettings.schoolId, schoolId))
    .for("update");
  return settings!;
}

async function syncBrandingMediaReferences(
  db: AppDb,
  settings: typeof schema.websiteSettings.$inferSelect,
  clock: Clock,
): Promise<void> {
  await syncMediaReferencesForContent(
    db,
    {
      schoolId: settings.schoolId,
      resourceType: "school_branding",
      resourceInternalId: settings.schoolId,
      resourcePublicId: settings.schoolId,
      values: [settings.logo, settings.sharedWidgets, settings.draftSharedWidgets],
    },
    clock,
  );
}

export type WebsiteBrandingDto = {
  title: string | null;
  subtitle: string | null;
  logo: MediaRef | null;
  themeId: string | null;
};

async function toBrandingDto(
  db: AppDb,
  settings: typeof schema.websiteSettings.$inferSelect,
): Promise<WebsiteBrandingDto> {
  const [logo] = await withFreshRefs(db, settings.schoolId, [
    normalizeMediaRef(settings.logo),
  ]);
  return {
    title: settings.title,
    subtitle: settings.subtitle,
    logo: logo!,
    themeId: settings.themeId,
  };
}

/** Creates the school's website settings and system pages. Runs inside the
 * school creation transaction. */
export async function provisionWebsite(
  db: AppDb,
  input: { schoolId: string },
  clock: Clock,
): Promise<void> {
  const now = clock.now();
  // Like main, the site title starts out as the school's name.
  const [school] = await db
    .select({ name: schema.schools.name })
    .from(schema.schools)
    .where(eq(schema.schools.id, input.schoolId))
    .limit(1);
  await db.insert(schema.websiteSettings).values({
    schoolId: input.schoolId,
    title: school?.name ?? null,
    sharedWidgets: DEFAULT_SHARED_WIDGETS,
    draftSharedWidgets: DEFAULT_SHARED_WIDGETS,
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(schema.websitePages).values(
    systemPages(school?.name).map((page) => {
      const layout = pageLayout(clock, page.body);
      return {
        id: uuidv7(clock),
        publicId: createPublicId(WEBSITE_PAGE_PUBLIC_ID_PREFIX, clock),
        schoolId: input.schoolId,
        name: page.name,
        slug: page.slug,
        deletable: false,
        layout,
        title: page.title,
        description: "",
        publishedAt: page.published ? now : null,
        draftLayout: layout,
        draftTitle: page.title,
        draftDescription: "",
        createdAt: now,
        updatedAt: now,
      };
    }),
  );
}

export async function getWebsiteBranding(
  db: AppDb,
  schoolId: string,
  clock: Clock,
): Promise<WebsiteBrandingDto> {
  return toBrandingDto(db, await loadSettings(db, schoolId, clock));
}

/** A logo from the media library must be an image within the branding limit. */
async function brandingLogoRejection(
  db: AppDb,
  schoolId: string,
  logo: MediaRef | null | undefined,
): Promise<string | null> {
  const mediaId = normalizeMediaRef(logo ?? null)?.mediaId;
  if (!mediaId) return null;
  const [media] = await db
    .select({ kind: schema.media.kind, byteSize: schema.media.byteSize })
    .from(schema.media)
    .where(and(eq(schema.media.schoolId, schoolId), eq(schema.media.publicId, mediaId)))
    .limit(1);
  if (!media) return null;
  if (media.kind !== "image") return "logo_not_image";
  if (media.byteSize > SCHOOL_BRANDING_IMAGE_MAX_BYTES) return "logo_too_large";
  return null;
}

export async function updateWebsiteBranding(
  db: AppDb,
  schoolId: string,
  patch: Partial<WebsiteBrandingDto>,
  clock: Clock,
): Promise<Result<WebsiteBrandingDto>> {
  if (patch.themeId && !BUILT_IN_THEME_IDS.has(patch.themeId)) {
    const [theme] = await db
      .select({ id: schema.websiteThemes.id })
      .from(schema.websiteThemes)
      .where(
        and(
          eq(schema.websiteThemes.schoolId, schoolId),
          eq(schema.websiteThemes.publicId, patch.themeId),
        ),
      )
      .limit(1);
    if (!theme) return invalid("theme_not_found");
  }
  // Empty or null means no title of its own; only spaces is a mistake.
  if (patch.title && !patch.title.trim()) return invalid("invalid_title");
  const logoRejection = await brandingLogoRejection(db, schoolId, patch.logo);
  if (logoRejection) return invalid(logoRejection);
  return db.transaction(async (tx) => {
    await loadSettings(tx as AppDb, schoolId, clock);
    const [updated] = await tx
      .update(schema.websiteSettings)
      .set({
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.subtitle !== undefined ? { subtitle: patch.subtitle } : {}),
        ...(patch.logo !== undefined ? { logo: normalizeMediaRef(patch.logo) } : {}),
        ...(patch.themeId !== undefined ? { themeId: patch.themeId } : {}),
        updatedAt: clock.now(),
      })
      .where(eq(schema.websiteSettings.schoolId, schoolId))
      .returning();
    await syncBrandingMediaReferences(tx as AppDb, updated!, clock);
    return { ok: true as const, value: await toBrandingDto(tx as AppDb, updated!) };
  });
}

export type PublicWebsiteSettingsDto = WebsiteBrandingDto & {
  theme: Record<string, unknown> | null;
};

export async function getPublicWebsiteSettings(
  db: AppDb,
  schoolId: string,
  clock: Clock,
): Promise<PublicWebsiteSettingsDto> {
  const settings = await loadSettings(db, schoolId, clock);
  let theme: Record<string, unknown> | null = null;
  if (settings.themeId && !BUILT_IN_THEME_IDS.has(settings.themeId)) {
    const [row] = await db
      .select({ style: schema.websiteThemes.style })
      .from(schema.websiteThemes)
      .where(
        and(
          eq(schema.websiteThemes.schoolId, schoolId),
          eq(schema.websiteThemes.publicId, settings.themeId),
        ),
      )
      .limit(1);
    theme = row?.style ?? null;
  }
  const branding = await toBrandingDto(db, settings);
  // Like main, and like the admin's branding form, a school without a site
  // title is titled with its name, so the header and page titles never go blank.
  if (!branding.title?.trim()) {
    const [school] = await db
      .select({ name: schema.schools.name })
      .from(schema.schools)
      .where(eq(schema.schools.id, schoolId))
      .limit(1);
    if (school?.name) branding.title = school.name;
  }
  return { ...branding, theme };
}

// ---------------------------------------------------------------------------
// Themes
// ---------------------------------------------------------------------------

export type WebsiteThemeDto = {
  themeId: string;
  name: string;
  style: Record<string, unknown>;
  createdAt: string | null;
  updatedAt: string | null;
};

function toThemeDto(row: typeof schema.websiteThemes.$inferSelect): WebsiteThemeDto {
  return {
    themeId: row.publicId,
    name: row.name,
    style: row.style,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listWebsiteThemes(
  db: AppDb,
  schoolId: string,
): Promise<WebsiteThemeDto[]> {
  const rows = await db
    .select()
    .from(schema.websiteThemes)
    .where(eq(schema.websiteThemes.schoolId, schoolId))
    .orderBy(desc(schema.websiteThemes.updatedAt));
  return rows.map(toThemeDto);
}

export async function createWebsiteTheme(
  db: AppDb,
  schoolId: string,
  input: { name: string; style: Record<string, unknown> },
  clock: Clock,
): Promise<WebsiteThemeDto> {
  const now = clock.now();
  const [row] = await db
    .insert(schema.websiteThemes)
    .values({
      id: uuidv7(clock),
      publicId: createPublicId(WEBSITE_THEME_PUBLIC_ID_PREFIX, clock),
      schoolId,
      name: input.name,
      style: input.style,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return toThemeDto(row!);
}

export async function updateWebsiteTheme(
  db: AppDb,
  schoolId: string,
  themeId: string,
  patch: { name?: string; style?: Record<string, unknown> },
  clock: Clock,
): Promise<Result<WebsiteThemeDto>> {
  const [row] = await db
    .update(schema.websiteThemes)
    .set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.style !== undefined ? { style: patch.style } : {}),
      updatedAt: clock.now(),
    })
    .where(
      and(
        eq(schema.websiteThemes.schoolId, schoolId),
        eq(schema.websiteThemes.publicId, themeId),
      ),
    )
    .returning();
  return row ? { ok: true, value: toThemeDto(row) } : notFound();
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

export type WebsiteContentSummaryDto = {
  id: string;
  name: string;
  kind: "page" | "blog";
  slug: string;
  status: WebsiteContentStatus;
  /** Pages only: the site's shared header/footer have unpublished edits. */
  sharedWidgetsHaveChanges?: boolean;
  deletable: boolean;
  featuredImage?: MediaRef | null;
  excerpt?: string | null;
  updatedAt?: string | null;
};

export type WebsitePageDto = WebsiteContentSummaryDto & {
  pageId: string;
  contentVersion: number;
  publishedAt: string | null;
  layout: WebsiteWidgetRow[];
  title: string | null;
  description: string | null;
  socialImage: MediaRef | null;
  robotsAllowed: boolean | null;
  draftLayout: WebsiteWidgetRow[];
  draftTitle: string | null;
  draftDescription: string | null;
  draftSocialImage: MediaRef | null;
  draftRobotsAllowed: boolean | null;
  createdAt: string;
  salesResourceType?: "product" | "community";
  salesResourceId?: string;
  salesResourceKind?: "course" | "download" | null;
};

type PageRow = typeof schema.websitePages.$inferSelect;

function toPageSummary(
  row: PageRow,
  settings?: SharedWidgetsSettings | null,
): WebsiteContentSummaryDto {
  return {
    id: row.publicId,
    name: row.name,
    kind: "page",
    slug: row.slug,
    status: derivePageStatus(row),
    ...(settings ? { sharedWidgetsHaveChanges: sharedWidgetsChanged(settings) } : {}),
    deletable: row.deletable,
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function toPageDto(
  db: AppDb,
  row: PageRow,
  settings: typeof schema.websiteSettings.$inferSelect,
): Promise<WebsitePageDto> {
  let salesResource: Pick<
    WebsitePageDto,
    "salesResourceType" | "salesResourceId" | "salesResourceKind"
  > = {};
  if (row.productId) {
    const [product] = await db
      .select({ publicId: schema.products.publicId, kind: schema.products.kind })
      .from(schema.products)
      .where(eq(schema.products.id, row.productId))
      .limit(1);
    if (product) {
      salesResource = {
        salesResourceType: "product",
        salesResourceId: product.publicId,
        salesResourceKind: product.kind,
      };
    }
  } else if (row.communityId) {
    const [community] = await db
      .select({ publicId: schema.communities.publicId })
      .from(schema.communities)
      .where(eq(schema.communities.id, row.communityId))
      .limit(1);
    if (community) {
      salesResource = {
        salesResourceType: "community",
        salesResourceId: community.publicId,
        salesResourceKind: null,
      };
    }
  }
  const [socialImage, draftSocialImage] = await withFreshRefs(db, row.schoolId, [
    normalizeMediaRef(row.socialImage),
    normalizeMediaRef(row.draftSocialImage),
  ]);
  return {
    ...toPageSummary(row, settings),
    pageId: row.publicId,
    contentVersion: row.contentVersion,
    deletable: row.deletable,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    layout: hydrateLayout(row.layout, settings.sharedWidgets),
    title: row.title,
    description: row.description,
    socialImage: socialImage!,
    robotsAllowed: row.robotsAllowed,
    draftLayout: hydrateLayout(row.draftLayout, settings.draftSharedWidgets),
    draftTitle: row.draftTitle,
    draftDescription: row.draftDescription,
    draftSocialImage: draftSocialImage!,
    draftRobotsAllowed: row.draftRobotsAllowed,
    createdAt: row.createdAt.toISOString(),
    ...salesResource,
  };
}

async function findPage(
  db: AppDb,
  schoolId: string,
  pageId: string,
): Promise<PageRow | null> {
  const [row] = await db
    .select()
    .from(schema.websitePages)
    .where(
      and(
        eq(schema.websitePages.schoolId, schoolId),
        eq(schema.websitePages.publicId, pageId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** The page as stored now, locked until the transaction ends, so the version
 * check, the changes and the write are one step. */
async function lockPage(tx: AppDb, id: string): Promise<PageRow | null> {
  const [row] = await tx
    .select()
    .from(schema.websitePages)
    .where(eq(schema.websitePages.id, id))
    .for("update");
  return row ?? null;
}

/** The shared draft header/footer are part of every page's draft, so a change
 * to them is one to the other pages too: a page open in another editor would
 * otherwise put the old ones back. Call with the settings locked. */
async function bumpOtherPageVersions(
  tx: AppDb,
  schoolId: string,
  pageId: string,
): Promise<void> {
  await tx
    .update(schema.websitePages)
    .set({ contentVersion: sql`${schema.websitePages.contentVersion} + 1` })
    .where(
      and(eq(schema.websitePages.schoolId, schoolId), ne(schema.websitePages.id, pageId)),
    );
}

async function syncPageMediaReferences(
  db: AppDb,
  page: PageRow,
  clock: Clock,
): Promise<void> {
  await syncMediaReferencesForContent(
    db,
    {
      schoolId: page.schoolId,
      resourceType: "website_page",
      resourceInternalId: page.id,
      resourcePublicId: page.publicId,
      values: [page.layout, page.draftLayout, page.socialImage, page.draftSocialImage],
    },
    clock,
  );
}

/** Ordinary pages only. Sales pages are edited from their product/community. */
export async function listWebsitePages(
  db: AppDb,
  schoolId: string,
): Promise<WebsiteContentSummaryDto[]> {
  const rows = await db
    .select()
    .from(schema.websitePages)
    .where(
      and(
        eq(schema.websitePages.schoolId, schoolId),
        isNull(schema.websitePages.productId),
        isNull(schema.websitePages.communityId),
      ),
    )
    .orderBy(desc(schema.websitePages.updatedAt));
  const [settings] = await db
    .select({
      sharedWidgets: schema.websiteSettings.sharedWidgets,
      draftSharedWidgets: schema.websiteSettings.draftSharedWidgets,
    })
    .from(schema.websiteSettings)
    .where(eq(schema.websiteSettings.schoolId, schoolId))
    .limit(1);
  return rows.map((row) => toPageSummary(row, settings));
}

export async function createWebsitePage(
  db: AppDb,
  schoolId: string,
  input: { name: string },
  clock: Clock,
): Promise<Result<WebsiteContentSummaryDto>> {
  const base = slugify(input.name) || "page";
  const slug = await uniqueSlug(base, (candidate) =>
    pageSlugTaken(db, schoolId, candidate),
  );
  const now = clock.now();
  const layout = pageLayout(clock);
  try {
    const [row] = await db
      .insert(schema.websitePages)
      .values({
        id: uuidv7(clock),
        publicId: createPublicId(WEBSITE_PAGE_PUBLIC_ID_PREFIX, clock),
        schoolId,
        name: input.name,
        slug,
        deletable: true,
        layout,
        draftLayout: layout,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return { ok: true, value: toPageSummary(row!) };
  } catch (error) {
    if (isUniqueViolation(error)) return conflict("slug_taken");
    throw error;
  }
}

export async function getWebsitePage(
  db: AppDb,
  schoolId: string,
  pageId: string,
  clock: Clock,
): Promise<Result<WebsitePageDto>> {
  const row = await findPage(db, schoolId, pageId);
  if (!row) return notFound();
  const settings = await loadSettings(db, schoolId, clock);
  return { ok: true, value: await toPageDto(db, row, settings) };
}

export type UpdateWebsitePageInput = Partial<{
  name: string;
  slug: string;
  layout: WebsiteWidgetRow[];
  title: string;
  description: string;
  socialImage: Record<string, unknown> | null;
  robotsAllowed: boolean;
}> &
  ContentVersionInput;

/** Writes builder and SEO fields to the draft columns. Name and slug changes
 * apply immediately; everything else waits for publish. */
export async function updateWebsitePage(
  db: AppDb,
  schoolId: string,
  pageId: string,
  patch: UpdateWebsitePageInput,
  clock: Clock,
): Promise<Result<WebsitePageDto>> {
  const existing = await findPage(db, schoolId, pageId);
  if (!existing) return notFound();

  let slug: string | undefined;
  if (patch.slug !== undefined) {
    if (!existing.deletable) return invalid("page_slug_fixed");
    slug = slugify(patch.slug);
    if (!slug) return invalid("invalid_slug");
    if (slug !== existing.slug && (await pageSlugTaken(db, schoolId, slug, existing.id))) {
      return conflict("slug_taken");
    }
  }

  try {
    return await db.transaction(async (tx) => {
      const settings =
        patch.layout === undefined
          ? await loadSettings(tx as AppDb, schoolId, clock)
          : await lockSettings(tx as AppDb, schoolId, clock);
      const current = await lockPage(tx as AppDb, existing.id);
      if (!current) return notFound();
      const mismatch = versionMismatch(patch, current);
      if (mismatch) return mismatch;
      let storedLayout: WebsiteWidgetRow[] | undefined;
      let nextSettings = settings;
      let sharedChanged = false;
      if (patch.layout !== undefined) {
        if (unknownBlock(patch.layout, current)) return invalid("unknown_page_block");
        const split = splitSubmittedLayout(
          patch.layout.map(withoutSampleCopy),
          settings.draftSharedWidgets,
        );
        if (!split.ok) return split;
        storedLayout = split.value.storedLayout;
        sharedChanged = draftSharedWidgetsChanged(
          settings.draftSharedWidgets,
          split.value.sharedWidgets,
        );
        const [updatedSettings] = await tx
          .update(schema.websiteSettings)
          .set({ draftSharedWidgets: split.value.sharedWidgets, updatedAt: clock.now() })
          .where(eq(schema.websiteSettings.schoolId, schoolId))
          .returning();
        nextSettings = updatedSettings!;
        await syncBrandingMediaReferences(tx as AppDb, nextSettings, clock);
      }
      const draft = {
        ...(storedLayout ? { draftLayout: storedLayout } : {}),
        ...(patch.title !== undefined ? { draftTitle: patch.title } : {}),
        ...(patch.description !== undefined
          ? { draftDescription: patch.description }
          : {}),
        ...(patch.socialImage !== undefined
          ? { draftSocialImage: normalizeMediaRef(patch.socialImage) }
          : {}),
        ...(patch.robotsAllowed !== undefined
          ? { draftRobotsAllowed: patch.robotsAllowed }
          : {}),
      };
      const changed = sharedChanged || pageDraftChanged(current, { ...current, ...draft });
      const [row] = await tx
        .update(schema.websitePages)
        .set({
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(slug !== undefined ? { slug } : {}),
          ...draft,
          contentVersion: current.contentVersion + (changed ? 1 : 0),
          updatedAt: clock.now(),
        })
        .where(eq(schema.websitePages.id, current.id))
        .returning();
      if (sharedChanged) await bumpOtherPageVersions(tx as AppDb, schoolId, current.id);
      await syncPageMediaReferences(tx as AppDb, row!, clock);
      return { ok: true as const, value: await toPageDto(tx as AppDb, row!, nextSettings) };
    });
  } catch (error) {
    if (slug !== undefined && isUniqueViolation(error)) return conflict("slug_taken");
    throw error;
  }
}

/** Promotes the page draft and the school's draft shared widgets. */
export async function publishWebsitePage(
  db: AppDb,
  schoolId: string,
  pageId: string,
  input: ContentVersionInput,
  clock: Clock,
): Promise<Result<WebsitePageDto>> {
  const existing = await findPage(db, schoolId, pageId);
  if (!existing) return notFound();
  return db.transaction(async (tx) => {
    const settings = await lockSettings(tx as AppDb, schoolId, clock);
    const current = await lockPage(tx as AppDb, existing.id);
    if (!current) return notFound();
    const mismatch = versionMismatch(input, current);
    if (mismatch) return mismatch;
    const now = clock.now();
    const [nextSettings] = await tx
      .update(schema.websiteSettings)
      .set({ sharedWidgets: settings.draftSharedWidgets, updatedAt: now })
      .where(eq(schema.websiteSettings.schoolId, schoolId))
      .returning();
    const [row] = await tx
      .update(schema.websitePages)
      .set({
        layout: current.draftLayout,
        title: current.draftTitle,
        description: current.draftDescription,
        socialImage: current.draftSocialImage,
        robotsAllowed: current.draftRobotsAllowed,
        publishedAt: now,
        updatedAt: now,
      })
      .where(eq(schema.websitePages.id, current.id))
      .returning();
    await syncBrandingMediaReferences(tx as AppDb, nextSettings!, clock);
    await syncPageMediaReferences(tx as AppDb, row!, clock);
    return { ok: true as const, value: await toPageDto(tx as AppDb, row!, nextSettings!) };
  });
}

/** Reverts the page draft and draft shared widgets to the published state. */
export async function discardWebsitePageDraft(
  db: AppDb,
  schoolId: string,
  pageId: string,
  input: ContentVersionInput,
  clock: Clock,
): Promise<Result<WebsitePageDto>> {
  const existing = await findPage(db, schoolId, pageId);
  if (!existing) return notFound();
  return db.transaction(async (tx) => {
    const settings = await lockSettings(tx as AppDb, schoolId, clock);
    const current = await lockPage(tx as AppDb, existing.id);
    if (!current) return notFound();
    const mismatch = versionMismatch(input, current);
    if (mismatch) return mismatch;
    const now = clock.now();
    const [nextSettings] = await tx
      .update(schema.websiteSettings)
      .set({ draftSharedWidgets: settings.sharedWidgets, updatedAt: now })
      .where(eq(schema.websiteSettings.schoolId, schoolId))
      .returning();
    const draft = {
      draftLayout: current.layout,
      draftTitle: current.title,
      draftDescription: current.description,
      draftSocialImage: current.socialImage,
      draftRobotsAllowed: current.robotsAllowed,
    };
    const sharedChanged = draftSharedWidgetsChanged(
      settings.draftSharedWidgets,
      settings.sharedWidgets,
    );
    const changed = sharedChanged || pageDraftChanged(current, draft);
    const [row] = await tx
      .update(schema.websitePages)
      .set({
        ...draft,
        contentVersion: current.contentVersion + (changed ? 1 : 0),
        updatedAt: now,
      })
      .where(eq(schema.websitePages.id, current.id))
      .returning();
    if (sharedChanged) await bumpOtherPageVersions(tx as AppDb, schoolId, current.id);
    await syncBrandingMediaReferences(tx as AppDb, nextSettings!, clock);
    await syncPageMediaReferences(tx as AppDb, row!, clock);
    return { ok: true as const, value: await toPageDto(tx as AppDb, row!, nextSettings!) };
  });
}

export type WebsiteDeleteInput = {
  schoolId: string;
  actorId: string;
  requestId: string;
};

/** Removes one website resource with its media references and audit event,
 * then deletes the media it was the last user of. */
async function deleteWebsiteResource(
  db: AppDb,
  mediaLit: MediaLitClient,
  input: WebsiteDeleteInput,
  resource: {
    resourceType: "website_page" | "blog_artwork";
    id: string;
    publicId: string;
    auditResourceType: string;
    action: string;
    remove: (tx: AppDb) => Promise<unknown>;
  },
  clock: Clock,
): Promise<void> {
  const references = and(
    eq(schema.mediaReferences.schoolId, input.schoolId),
    eq(schema.mediaReferences.resourceType, resource.resourceType),
    eq(schema.mediaReferences.resourceInternalId, resource.id),
  );
  const mediaIds = await db.transaction(async (tx) => {
    const released = await tx
      .delete(schema.mediaReferences)
      .where(references)
      .returning({ mediaId: schema.mediaReferences.mediaId });
    await resource.remove(tx as AppDb);
    await tx.insert(schema.auditEvents).values({
      id: uuidv7(clock),
      schoolId: input.schoolId,
      actorId: input.actorId,
      action: resource.action,
      resourceType: resource.auditResourceType,
      resourceId: resource.publicId,
      requestId: input.requestId,
      createdAt: clock.now(),
    });
    return released.map((row) => row.mediaId);
  });
  await deleteUnreferencedMedia(db, mediaLit, { ...input, mediaIds }, clock);
}

/** Deletes an ordinary page. The home page, system pages and sales pages are
 * not deletable; sales pages go with their product or community. */
export async function deleteWebsitePage(
  db: AppDb,
  mediaLit: MediaLitClient,
  input: WebsiteDeleteInput,
  pageId: string,
  clock: Clock,
): Promise<Result<null>> {
  const existing = await findPage(db, input.schoolId, pageId);
  if (!existing) return notFound();
  if (!existing.deletable || existing.productId || existing.communityId) {
    return conflict("page_not_deletable");
  }
  await deleteWebsiteResource(
    db,
    mediaLit,
    input,
    {
      resourceType: "website_page",
      id: existing.id,
      publicId: existing.publicId,
      auditResourceType: "website_page",
      action: "website_page.deleted",
      remove: (tx) =>
        tx.delete(schema.websitePages).where(eq(schema.websitePages.id, existing.id)),
    },
    clock,
  );
  return { ok: true, value: null };
}

export type PublicWebsitePageDto = {
  pageId: string;
  name: string;
  slug: string;
  layout: WebsiteWidgetRow[];
  title: string | null;
  description: string | null;
  socialImage: MediaRef | null;
  robotsAllowed: boolean | null;
  publishedAt: string | null;
  updatedAt: string | null;
};

/** Published-only read for storefront rendering. A sales page is only public
 * while its product is published or its community is active. */
export async function getPublishedWebsitePage(
  db: AppDb,
  schoolId: string,
  slug: string,
  clock: Clock,
): Promise<PublicWebsitePageDto | null> {
  const [row] = await db
    .select({ page: schema.websitePages })
    .from(schema.websitePages)
    .leftJoin(schema.products, eq(schema.products.id, schema.websitePages.productId))
    .leftJoin(
      schema.communities,
      eq(schema.communities.id, schema.websitePages.communityId),
    )
    .where(
      and(
        eq(schema.websitePages.schoolId, schoolId),
        eq(schema.websitePages.slug, slug),
        isNotNull(schema.websitePages.publishedAt),
        or(
          isNull(schema.websitePages.productId),
          eq(schema.products.status, "published"),
        ),
        or(
          isNull(schema.websitePages.communityId),
          isNull(schema.communities.deletedAt),
        ),
      ),
    )
    .limit(1);
  if (!row) return null;
  const settings = await loadSettings(db, schoolId, clock);
  const page = row.page;
  const [socialImage] = await withFreshRefs(db, schoolId, [
    normalizeMediaRef(page.socialImage),
  ]);
  return {
    pageId: page.publicId,
    name: page.name,
    slug: page.slug,
    layout: hydrateLayout(page.layout, settings.sharedWidgets),
    title: page.title,
    description: page.description,
    socialImage: socialImage!,
    robotsAllowed: page.robotsAllowed,
    publishedAt: page.publishedAt?.toISOString() ?? null,
    updatedAt: page.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Sales pages
// ---------------------------------------------------------------------------

export type SalesPageResourceType = "product" | "community";

export type SalesPageDto = {
  resourceType: SalesPageResourceType;
  resourceId: string;
  slug: string;
  pageId: string | null;
};

function salesPageBody(input: {
  resourceType: SalesPageResourceType;
  resourcePublicId: string;
  productKind?: "course" | "download";
}): WebsiteWidgetRow[] {
  const id = input.resourcePublicId;
  if (input.resourceType === "community") {
    return [
      {
        widgetId: `${id}-sales-banner`,
        name: "courselit-community",
        deletable: false,
        moveable: true,
        shared: false,
        settings: { textPosition: "left", textAlignment: "left" },
      },
    ];
  }
  return [
    {
      widgetId: `${id}-sales-banner`,
      name: "courselit-product",
      deletable: false,
      moveable: true,
      shared: false,
      settings: { textPosition: "left", textAlignment: "left" },
    },
    ...(input.productKind === "course"
      ? [
          {
            widgetId: `${id}-sales-curriculum`,
            name: "courselit-product-curriculum",
            deletable: false,
            moveable: true,
            shared: false,
            settings: {
              title: "Curriculum",
              headerAlignment: "center",
              openByDefault: false,
            },
          },
        ]
      : []),
  ];
}

/** Creates a resource's published sales page, or keeps an existing one's
 * name and slug in sync with the resource. Existing layouts are never
 * overwritten. Runs inside the resource's create/update transaction. */
export async function ensureSalesPage(
  db: AppDb,
  input: {
    schoolId: string;
    resourceType: SalesPageResourceType;
    resourceId: string;
    resourcePublicId: string;
    name: string;
    description: string;
    slug: string;
    productKind?: "course" | "download";
  },
  clock: Clock,
): Promise<void> {
  const ownerColumn =
    input.resourceType === "product"
      ? schema.websitePages.productId
      : schema.websitePages.communityId;
  const [existing] = await db
    .select()
    .from(schema.websitePages)
    .where(eq(ownerColumn, input.resourceId))
    .limit(1);
  const now = clock.now();
  const name = `${input.name} sales page`;
  if (existing) {
    if (existing.name !== name || existing.slug !== input.slug) {
      await db
        .update(schema.websitePages)
        .set({ name, slug: input.slug, updatedAt: now })
        .where(eq(schema.websitePages.id, existing.id));
    }
    return;
  }
  const layout = pageLayout(clock, salesPageBody(input));
  await db.insert(schema.websitePages).values({
    id: uuidv7(clock),
    publicId: createPublicId(WEBSITE_PAGE_PUBLIC_ID_PREFIX, clock),
    schoolId: input.schoolId,
    ...(input.resourceType === "product"
      ? { productId: input.resourceId }
      : { communityId: input.resourceId }),
    name,
    slug: input.slug,
    deletable: false,
    layout,
    title: input.name,
    description: input.description,
    robotsAllowed: true,
    publishedAt: now,
    draftLayout: layout,
    draftTitle: input.name,
    draftDescription: input.description,
    draftRobotsAllowed: true,
    createdAt: now,
    updatedAt: now,
  });
}

export async function getSalesPage(
  db: AppDb,
  schoolId: string,
  resourceType: SalesPageResourceType,
  resourcePublicId: string,
): Promise<SalesPageDto | null> {
  const resource =
    resourceType === "product"
      ? (
          await db
            .select({
              publicId: schema.products.publicId,
              slug: schema.products.slug,
              pageId: schema.websitePages.publicId,
            })
            .from(schema.products)
            .leftJoin(
              schema.websitePages,
              eq(schema.websitePages.productId, schema.products.id),
            )
            .where(
              and(
                eq(schema.products.schoolId, schoolId),
                eq(schema.products.publicId, resourcePublicId),
              ),
            )
            .limit(1)
        )[0]
      : (
          await db
            .select({
              publicId: schema.communities.publicId,
              slug: schema.communities.slug,
              pageId: schema.websitePages.publicId,
            })
            .from(schema.communities)
            .leftJoin(
              schema.websitePages,
              eq(schema.websitePages.communityId, schema.communities.id),
            )
            .where(
              and(
                eq(schema.communities.schoolId, schoolId),
                eq(schema.communities.publicId, resourcePublicId),
                isNull(schema.communities.deletedAt),
              ),
            )
            .limit(1)
        )[0];
  if (!resource) return null;
  return {
    resourceType,
    resourceId: resource.publicId,
    slug: resource.slug,
    pageId: resource.pageId ?? null,
  };
}

// ---------------------------------------------------------------------------
// Blog posts
// ---------------------------------------------------------------------------

type BlogRow = typeof schema.blogPosts.$inferSelect;

export type BlogPostDto = WebsiteContentSummaryDto & {
  blogId: string;
  contentVersion: number;
  publishedAt: string | null;
  title: string | null;
  content: Record<string, unknown> | null;
  meta: Record<string, unknown>;
  draftTitle: string;
  draftContent: Record<string, unknown>;
  draftExcerpt: string | null;
  draftFeaturedImage: MediaRef | null;
  draftMeta: Record<string, unknown>;
  createdAt: string;
};

function toBlogSummary(row: BlogRow): WebsiteContentSummaryDto {
  const featuredImage = normalizeMediaRef(row.draftFeaturedImage ?? row.featuredImage);
  const excerpt = row.draftExcerpt ?? row.excerpt ?? null;
  return {
    id: row.publicId,
    name: row.draftTitle || row.title || "Untitled blog",
    kind: "blog",
    slug: row.slug,
    status: deriveBlogStatus(row),
    deletable: true,
    featuredImage,
    excerpt,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toBlogDto(row: BlogRow): BlogPostDto {
  return {
    ...toBlogSummary(row),
    blogId: row.publicId,
    contentVersion: row.contentVersion,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    title: row.title,
    content: row.content,
    meta: row.meta,
    draftTitle: row.draftTitle,
    draftContent: row.draftContent,
    draftExcerpt: row.draftExcerpt,
    draftFeaturedImage: normalizeMediaRef(row.draftFeaturedImage),
    draftMeta: row.draftMeta,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Blog posts with featured image links that work now (see `media-links.ts`). */
async function withFreshImages<T extends { featuredImage?: MediaRef | null }>(
  db: AppDb,
  schoolId: string,
  posts: T[],
): Promise<T[]> {
  const images = await withFreshRefs(
    db,
    schoolId,
    posts.map((post) => post.featuredImage ?? null),
  );
  return posts.map((post, index) => ({ ...post, featuredImage: images[index]! }));
}

async function blogDto(db: AppDb, row: BlogRow): Promise<BlogPostDto> {
  const dto = toBlogDto(row);
  const [featuredImage, draftFeaturedImage] = await withFreshRefs(db, row.schoolId, [
    dto.featuredImage ?? null,
    dto.draftFeaturedImage,
  ]);
  return {
    ...dto,
    featuredImage: featuredImage!,
    draftFeaturedImage: draftFeaturedImage!,
  };
}

async function findBlogPost(
  db: AppDb,
  schoolId: string,
  blogId: string,
): Promise<BlogRow | null> {
  const [row] = await db
    .select()
    .from(schema.blogPosts)
    .where(and(eq(schema.blogPosts.schoolId, schoolId), eq(schema.blogPosts.publicId, blogId)))
    .limit(1);
  return row ?? null;
}

/** The post as stored now, locked until the transaction ends (see `lockPage`). */
async function lockBlogPost(tx: AppDb, id: string): Promise<BlogRow | null> {
  const [row] = await tx
    .select()
    .from(schema.blogPosts)
    .where(eq(schema.blogPosts.id, id))
    .for("update");
  return row ?? null;
}

async function syncBlogMediaReferences(
  db: AppDb,
  post: BlogRow,
  clock: Clock,
): Promise<void> {
  await syncMediaReferencesForContent(
    db,
    {
      schoolId: post.schoolId,
      resourceType: "blog_artwork",
      resourceInternalId: post.id,
      resourcePublicId: post.publicId,
      values: [post.content, post.draftContent, post.featuredImage, post.draftFeaturedImage],
    },
    clock,
  );
}

export async function listBlogPosts(
  db: AppDb,
  schoolId: string,
): Promise<WebsiteContentSummaryDto[]> {
  const rows = await db
    .select()
    .from(schema.blogPosts)
    .where(eq(schema.blogPosts.schoolId, schoolId))
    .orderBy(desc(schema.blogPosts.updatedAt));
  return withFreshImages(db, schoolId, rows.map(toBlogSummary));
}

export async function createBlogPost(
  db: AppDb,
  schoolId: string,
  input: { title: string; authorUserId: string },
  clock: Clock,
): Promise<Result<WebsiteContentSummaryDto>> {
  const [author] = await db
    .select({ id: schema.schoolAccounts.id })
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        eq(schema.schoolAccounts.userId, input.authorUserId),
      ),
    )
    .limit(1);
  const base = slugify(input.title) || "post";
  const slug = await uniqueSlug(base, (candidate) =>
    blogSlugTaken(db, schoolId, candidate),
  );
  const now = clock.now();
  try {
    const [row] = await db
      .insert(schema.blogPosts)
      .values({
        id: uuidv7(clock),
        publicId: createPublicId(BLOG_POST_PUBLIC_ID_PREFIX, clock),
        schoolId,
        authorSchoolAccountId: author?.id ?? null,
        slug,
        draftTitle: input.title,
        draftContent: { ...EMPTY_RICH_TEXT, content: [] },
        draftMeta: { tags: [] },
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return { ok: true, value: toBlogSummary(row!) };
  } catch (error) {
    if (isUniqueViolation(error)) return conflict("slug_taken");
    throw error;
  }
}

export async function getBlogPost(
  db: AppDb,
  schoolId: string,
  blogId: string,
): Promise<Result<BlogPostDto>> {
  const row = await findBlogPost(db, schoolId, blogId);
  return row ? { ok: true, value: await blogDto(db, row) } : notFound();
}

export type UpdateBlogPostInput = Partial<{
  slug: string;
  title: string;
  content: Record<string, unknown>;
  excerpt: string;
  featuredImage: MediaRef | null;
  meta: Record<string, unknown>;
}> &
  ContentVersionInput;

/** Writes to the draft columns. The slug applies immediately; `meta` is
 * shallow-merged so callers can patch a single field. */
export async function updateBlogPost(
  db: AppDb,
  schoolId: string,
  blogId: string,
  patch: UpdateBlogPostInput,
  clock: Clock,
): Promise<Result<BlogPostDto>> {
  const existing = await findBlogPost(db, schoolId, blogId);
  if (!existing) return notFound();
  const refusal = await privateArtworkRefusal(
    db,
    schoolId,
    [patch.featuredImage],
    [existing.draftFeaturedImage, existing.featuredImage],
  );
  if (refusal) return { ok: false, error: refusal };
  let slug: string | undefined;
  if (patch.slug !== undefined) {
    slug = slugify(patch.slug);
    if (!slug) return invalid("invalid_slug");
    if (slug !== existing.slug && (await blogSlugTaken(db, schoolId, slug, existing.id))) {
      return conflict("slug_taken");
    }
  }
  try {
    return await db.transaction(async (tx) => {
      const current = await lockBlogPost(tx as AppDb, existing.id);
      if (!current) return notFound();
      const mismatch = versionMismatch(patch, current);
      if (mismatch) return mismatch;
      const draft = {
        ...(patch.title !== undefined ? { draftTitle: patch.title } : {}),
        ...(patch.content !== undefined ? { draftContent: patch.content } : {}),
        ...(patch.excerpt !== undefined ? { draftExcerpt: patch.excerpt } : {}),
        ...(patch.featuredImage !== undefined
          ? { draftFeaturedImage: normalizeMediaRef(patch.featuredImage) }
          : {}),
        ...(patch.meta !== undefined
          ? { draftMeta: { ...current.draftMeta, ...patch.meta } }
          : {}),
      };
      const changed = blogDraftChanged(current, { ...current, ...draft });
      const [row] = await tx
        .update(schema.blogPosts)
        .set({
          ...(slug !== undefined ? { slug } : {}),
          ...draft,
          contentVersion: current.contentVersion + (changed ? 1 : 0),
          updatedAt: clock.now(),
        })
        .where(eq(schema.blogPosts.id, current.id))
        .returning();
      await syncBlogMediaReferences(tx as AppDb, row!, clock);
      return { ok: true as const, value: await blogDto(tx as AppDb, row!) };
    });
  } catch (error) {
    if (slug !== undefined && isUniqueViolation(error)) return conflict("slug_taken");
    throw error;
  }
}

/** Rich text nodes that show nothing until something is written in them. */
const TEXT_CONTAINERS: ReadonlySet<string> = new Set([
  "doc",
  "paragraph",
  "heading",
  "blockquote",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "codeBlock",
  "hardBreak",
]);

/**
 * Whether rich text shows a reader anything: written text, or any block that
 * isn't just a place for text, such as an image, a video or an embed.
 */
export function hasRichTextContent(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const { type, text, content } = node as {
    type?: unknown;
    text?: unknown;
    content?: unknown;
  };
  if (type === "text") return typeof text === "string" && text.trim() !== "";
  if (typeof type === "string" && !TEXT_CONTAINERS.has(type)) return true;
  return Array.isArray(content) && content.some(hasRichTextContent);
}

/** Puts the draft on the site. A post without content is refused. */
export async function publishBlogPost(
  db: AppDb,
  schoolId: string,
  blogId: string,
  input: ContentVersionInput,
  clock: Clock,
): Promise<Result<BlogPostDto>> {
  const existing = await findBlogPost(db, schoolId, blogId);
  if (!existing) return notFound();
  return db.transaction(async (tx) => {
    const current = await lockBlogPost(tx as AppDb, existing.id);
    if (!current) return notFound();
    const mismatch = versionMismatch(input, current);
    if (mismatch) return mismatch;
    if (!hasRichTextContent(current.draftContent)) {
      return conflict("blog_content_required");
    }
    const now = clock.now();
    const [row] = await tx
      .update(schema.blogPosts)
      .set({
        title: current.draftTitle,
        content: current.draftContent,
        excerpt: current.draftExcerpt,
        featuredImage: current.draftFeaturedImage,
        meta: current.draftMeta,
        publishedAt: now,
        updatedAt: now,
      })
      .where(eq(schema.blogPosts.id, existing.id))
      .returning();
    await syncBlogMediaReferences(tx as AppDb, row!, clock);
    return { ok: true as const, value: await blogDto(tx as AppDb, row!) };
  });
}

/**
 * Takes a blog post off the site. Its draft keeps the latest writing, so
 * publishing again puts it back; until then visitors and the sitemap don't
 * see it.
 */
export async function unpublishBlogPost(
  db: AppDb,
  schoolId: string,
  blogId: string,
  clock: Clock,
): Promise<Result<BlogPostDto>> {
  const existing = await findBlogPost(db, schoolId, blogId);
  if (!existing) return notFound();
  if (!existing.publishedAt) return { ok: true, value: await blogDto(db, existing) };
  const [row] = await db
    .update(schema.blogPosts)
    .set({ publishedAt: null, updatedAt: clock.now() })
    .where(eq(schema.blogPosts.id, existing.id))
    .returning();
  return { ok: true, value: await blogDto(db, row!) };
}

export async function deleteBlogPost(
  db: AppDb,
  mediaLit: MediaLitClient,
  input: WebsiteDeleteInput,
  blogId: string,
  clock: Clock,
): Promise<Result<null>> {
  const existing = await findBlogPost(db, input.schoolId, blogId);
  if (!existing) return notFound();
  await deleteWebsiteResource(
    db,
    mediaLit,
    input,
    {
      resourceType: "blog_artwork",
      id: existing.id,
      publicId: existing.publicId,
      auditResourceType: "blog_post",
      action: "blog_post.deleted",
      remove: (tx) =>
        tx.delete(schema.blogPosts).where(eq(schema.blogPosts.id, existing.id)),
    },
    clock,
  );
  return { ok: true, value: null };
}

export async function discardBlogPostDraft(
  db: AppDb,
  schoolId: string,
  blogId: string,
  input: ContentVersionInput,
  clock: Clock,
): Promise<Result<BlogPostDto>> {
  const existing = await findBlogPost(db, schoolId, blogId);
  if (!existing) return notFound();
  return db.transaction(async (tx) => {
    const current = await lockBlogPost(tx as AppDb, existing.id);
    if (!current) return notFound();
    const mismatch = versionMismatch(input, current);
    if (mismatch) return mismatch;
    if (!current.publishedAt) {
      return { ok: true as const, value: await blogDto(tx as AppDb, current) };
    }
    const draft = {
      draftTitle: current.title ?? current.draftTitle,
      draftContent: current.content ?? { ...EMPTY_RICH_TEXT, content: [] },
      draftExcerpt: current.excerpt,
      draftFeaturedImage: current.featuredImage,
      draftMeta: current.meta,
    };
    const changed = blogDraftChanged(current, draft);
    const [row] = await tx
      .update(schema.blogPosts)
      .set({
        ...draft,
        contentVersion: current.contentVersion + (changed ? 1 : 0),
        updatedAt: clock.now(),
      })
      .where(eq(schema.blogPosts.id, existing.id))
      .returning();
    await syncBlogMediaReferences(tx as AppDb, row!, clock);
    return { ok: true as const, value: await blogDto(tx as AppDb, row!) };
  });
}

export type PublicBlogPostDto = {
  blogId: string;
  slug: string;
  title: string | null;
  content: Record<string, unknown> | null;
  excerpt: string | null;
  featuredImage: MediaRef | null;
  meta: Record<string, unknown>;
  author: { name: string; imageUrl: string | null } | null;
  createdAt: string;
  publishedAt: string | null;
  updatedAt: string;
};

const publicBlogColumns = {
  post: schema.blogPosts,
  authorName: schema.schoolAccounts.displayName,
  authorAvatar: schema.schoolAccounts.avatar,
};

function toPublicBlogDto(row: {
  post: BlogRow;
  authorName: string | null;
  authorAvatar: MediaRef | null;
}): PublicBlogPostDto {
  const post = row.post;
  return {
    blogId: post.publicId,
    slug: post.slug,
    title: post.title,
    content: post.content,
    excerpt: post.excerpt,
    featuredImage: normalizeMediaRef(post.featuredImage),
    meta: post.meta,
    author: row.authorName
      ? { name: row.authorName, imageUrl: row.authorAvatar?.url ?? null }
      : null,
    createdAt: post.createdAt.toISOString(),
    publishedAt: post.publishedAt?.toISOString() ?? null,
    updatedAt: post.updatedAt.toISOString(),
  };
}

export async function listPublishedBlogPosts(
  db: AppDb,
  schoolId: string,
): Promise<{ items: PublicBlogPostDto[]; total: number }> {
  const rows = await db
    .select(publicBlogColumns)
    .from(schema.blogPosts)
    .leftJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.blogPosts.authorSchoolAccountId),
    )
    .where(
      and(eq(schema.blogPosts.schoolId, schoolId), isNotNull(schema.blogPosts.publishedAt)),
    )
    .orderBy(desc(schema.blogPosts.publishedAt));
  return {
    items: await withFreshImages(db, schoolId, rows.map(toPublicBlogDto)),
    total: rows.length,
  };
}

export async function getPublishedBlogPost(
  db: AppDb,
  schoolId: string,
  slug: string,
): Promise<PublicBlogPostDto | null> {
  const [row] = await db
    .select(publicBlogColumns)
    .from(schema.blogPosts)
    .leftJoin(
      schema.schoolAccounts,
      eq(schema.schoolAccounts.id, schema.blogPosts.authorSchoolAccountId),
    )
    .where(
      and(
        eq(schema.blogPosts.schoolId, schoolId),
        eq(schema.blogPosts.slug, slug),
        isNotNull(schema.blogPosts.publishedAt),
      ),
    )
    .limit(1);
  if (!row) return null;
  return (await withFreshImages(db, schoolId, [toPublicBlogDto(row)]))[0]!;
}

// ---------------------------------------------------------------------------
// Sitemap
// ---------------------------------------------------------------------------

export type PublicSitemapEntryDto = { slug: string; title: string; updatedAt: string };

/** What a school's storefront sitemap lists: published standalone pages,
 * public products and live communities (their sales pages), and published
 * blog posts. Pages whose search setting is off are left out. The storefront
 * turns these into URLs. */
export type PublicSitemapDto = {
  pages: PublicSitemapEntryDto[];
  products: PublicSitemapEntryDto[];
  communities: PublicSitemapEntryDto[];
  blogPosts: PublicSitemapEntryDto[];
};

export async function getPublicSitemap(
  db: AppDb,
  schoolId: string,
): Promise<PublicSitemapDto> {
  // A sales page set to "hide from search engines" hides its product too.
  const indexable = or(
    isNull(schema.websitePages.robotsAllowed),
    ne(schema.websitePages.robotsAllowed, false),
  );
  const [pages, products, communities, blogPosts] = await Promise.all([
    db
      .select({
        slug: schema.websitePages.slug,
        title: sql<string>`coalesce(nullif(${schema.websitePages.title}, ''), ${schema.websitePages.name})`,
        updatedAt: schema.websitePages.updatedAt,
      })
      .from(schema.websitePages)
      .where(
        and(
          eq(schema.websitePages.schoolId, schoolId),
          isNull(schema.websitePages.productId),
          isNull(schema.websitePages.communityId),
          isNotNull(schema.websitePages.publishedAt),
          indexable,
        ),
      ),
    db
      .select({
        slug: schema.products.slug,
        title: schema.products.title,
        updatedAt: schema.products.updatedAt,
      })
      .from(schema.products)
      .leftJoin(
        schema.websitePages,
        eq(schema.websitePages.productId, schema.products.id),
      )
      .where(
        and(
          eq(schema.products.schoolId, schoolId),
          eq(schema.products.status, "published"),
          eq(schema.products.privacy, "public"),
          indexable,
        ),
      ),
    db
      .select({
        slug: schema.communities.slug,
        title: schema.communities.name,
        updatedAt: schema.communities.updatedAt,
      })
      .from(schema.communities)
      .leftJoin(
        schema.websitePages,
        eq(schema.websitePages.communityId, schema.communities.id),
      )
      .where(
        and(
          eq(schema.communities.schoolId, schoolId),
          eq(schema.communities.enabled, true),
          isNull(schema.communities.deletedAt),
          indexable,
        ),
      ),
    db
      .select({
        slug: schema.blogPosts.slug,
        title: sql<string>`coalesce(nullif(${schema.blogPosts.title}, ''), ${schema.blogPosts.slug})`,
        updatedAt: schema.blogPosts.updatedAt,
      })
      .from(schema.blogPosts)
      .where(
        and(eq(schema.blogPosts.schoolId, schoolId), isNotNull(schema.blogPosts.publishedAt)),
      )
      .orderBy(desc(schema.blogPosts.publishedAt)),
  ]);
  const toEntry = (row: {
    slug: string;
    title: string | null;
    updatedAt: Date;
  }): PublicSitemapEntryDto => ({
    slug: row.slug,
    title: row.title?.trim() || row.slug,
    updatedAt: row.updatedAt.toISOString(),
  });
  return {
    pages: pages.map(toEntry),
    products: products.map(toEntry),
    communities: communities.map(toEntry),
    blogPosts: blogPosts.map(toEntry),
  };
}
