import { describe, expect, it } from "bun:test";
import { readdirSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { storefrontOriginForHost } from "./schools.js";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { MemoryMediaLitClient } from "./media.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { ensureLiveLesson } from "./test-live-lesson.js";
import { hasRichTextContent, RESERVED_PAGE_SLUGS } from "./website.js";

type Runtime = Awaited<ReturnType<typeof createPgliteRuntime>>;
type World = Awaited<ReturnType<typeof seedWorld>>;
type Widget = {
  widgetId: string;
  name: string;
  deletable: boolean;
  moveable: boolean;
  shared: boolean;
  settings?: Record<string, unknown>;
};
type PageBody = {
  id: string;
  slug: string;
  status: string;
  sharedWidgetsHaveChanges?: boolean;
  layout: Widget[];
  draftLayout: Widget[];
  draftTitle: string | null;
  title: string | null;
  salesResourceType?: string;
  salesResourceId?: string;
};

async function setup(options: { mediaLit?: MemoryMediaLitClient } = {}) {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, ...options });
  const world = await seedWorld(runtime, clock);
  const admin = (method: string, path: string, body?: unknown) =>
    dispatch(runtime, {
      method,
      path,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      ...(body === undefined ? {} : { body }),
    });
  // Public routes name the school in the path: `/v1/public/:schoolId/...`.
  const publicGet = (path: string) =>
    dispatch(runtime, {
      method: "GET",
      path: path.replace(/^\/v1\/public\//, `/v1/public/${world.schoolA.publicId}/`),
      headers: {},
    });
  return { clock, runtime, world, admin, publicGet };
}

async function pageBySlug(runtime: Runtime, world: World, slug: string) {
  const [row] = await runtime.db
    .select({ publicId: schema.websitePages.publicId })
    .from(schema.websitePages)
    .where(
      and(
        eq(schema.websitePages.schoolId, world.schoolA.id),
        eq(schema.websitePages.slug, slug),
      ),
    );
  return row!.publicId;
}

describe.serial("school website", () => {
  it("lists ordinary pages and keeps sales pages with their resource", async () => {
    const { runtime, world, admin, publicGet } = await setup();
    try {
      const listed = await admin("GET", "/v1/school/website/pages");
      expect(listed.status).toBe(200);
      const slugs = (listed.body as { items: Array<{ slug: string }> }).items
        .map((page) => page.slug)
        .sort();
      expect(slugs).toEqual(["", "privacy", "terms"]);

      // Real content only: the homepage is data-driven blocks with no baked-in
      // copy, and the legal pages start as unpublished drafts.
      const byslug = Object.fromEntries(
        (listed.body as { items: Array<{ slug: string; status: string }> }).items.map(
          (page) => [page.slug, page.status],
        ),
      );
      expect(byslug[""]).toBe("published");
      expect(byslug["terms"]).toBe("draft");
      expect(byslug["privacy"]).toBe("draft");
      const homeBody = (
        await admin("GET", `/v1/school/website/pages/${await pageBySlug(runtime, world, "")}`)
      ).body as PageBody;
      expect(homeBody.layout.map((widget) => widget.name)).toEqual([
        "header",
        "courselit-home-hero",
        "courselit-home-offers",
        "newsletter-signup",
        "footer",
      ]);
      const homeJson = JSON.stringify(homeBody.layout);
      for (const old of ["Ask user to take action", "Eye Catching", "7OP2bU9RWVE", "CourseLit"]) {
        expect(homeJson).not.toContain(old);
      }
      expect((await publicGet("/v1/public/site/pages?slug=terms")).status).toBe(404);

      // The legal drafts hold editable starter text that names the school.
      for (const [slug, heading] of [
        ["terms", "Refunds"],
        ["privacy", "What we collect"],
      ] as const) {
        const legal = (
          await admin("GET", `/v1/school/website/pages/${await pageBySlug(runtime, world, slug)}`)
        ).body as PageBody;
        expect(legal.layout.map((widget) => widget.name)).toEqual([
          "header",
          "rich-text",
          "footer",
        ]);
        const legalJson = JSON.stringify(legal.layout[1]!.settings);
        expect(legalJson).toContain(heading);
        expect(legalJson).toContain("School A");
      }

      const salesPage = await admin(
        "GET",
        `/v1/sales-pages/product/${world.noteA.publicId}`,
      );
      expect(salesPage.body).toMatchObject({
        resourceType: "product",
        resourceId: world.noteA.publicId,
        slug: "seed-product",
      });
      const salesPageId = (salesPage.body as { pageId: string }).pageId;
      const page = await admin("GET", `/v1/school/website/pages/${salesPageId}`);
      expect(page.body).toMatchObject({
        slug: "seed-product",
        status: "published",
        salesResourceType: "product",
        salesResourceId: world.noteA.publicId,
        salesResourceKind: "course",
      });
      const names = (page.body as PageBody).layout.map((widget) => widget.name);
      expect(names).toEqual([
        "header",
        "courselit-product",
        "courselit-product-curriculum",
        "footer",
      ]);

      // Sales page slugs follow their product and cannot be edited directly.
      const slugEdit = await admin("PATCH", `/v1/school/website/pages/${salesPageId}`, {
        slug: "elsewhere",
      });
      expect(slugEdit.status).toBe(400);
      const renamed = await admin("PATCH", `/v1/products/${world.noteA.publicId}`, {
        slug: "renamed-product",
      });
      expect(renamed.status).toBe(200);
      const afterRename = await admin("GET", `/v1/school/website/pages/${salesPageId}`);
      expect(afterRename.body).toMatchObject({ slug: "renamed-product" });
    } finally {
      await runtime.close();
    }
  });

  it("saves to the draft, publishes, and discards with shared header and footer", async () => {
    const { runtime, world, admin, publicGet } = await setup();
    try {
      const created = await admin("POST", "/v1/school/website/pages", {
        name: "About us",
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ slug: "about-us", status: "draft" });
      const pageId = (created.body as { id: string }).id;
      expect((await publicGet("/v1/public/site/pages?slug=about-us")).status).toBe(404);

      const page = (await admin("GET", `/v1/school/website/pages/${pageId}`))
        .body as PageBody;
      const [header, footer] = [page.draftLayout[0]!, page.draftLayout.at(-1)!];
      const saved = await admin("PATCH", `/v1/school/website/pages/${pageId}`, {
        title: "About",
        layout: [
          { ...header, settings: { ...header.settings, logoText: "Acme" } },
          {
            widgetId: "about-copy",
            name: "rich-text",
            deletable: true,
            moveable: true,
            shared: false,
            settings: { alignment: "left" },
          },
          footer,
        ],
      });
      expect(saved.status).toBe(200);
      const savedBody = saved.body as PageBody;
      expect(savedBody.draftTitle).toBe("About");
      expect(savedBody.title).toBeNull();
      expect(savedBody.draftLayout.map((widget) => widget.name)).toEqual([
        "header",
        "rich-text",
        "footer",
      ]);

      // The draft header is shared: every page's draft sees it, but the
      // published homepage keeps the old header until something publishes.
      const homeId = await pageBySlug(runtime, world, "");
      const home = (await admin("GET", `/v1/school/website/pages/${homeId}`))
        .body as PageBody;
      expect(home.draftLayout[0]!.settings?.logoText).toBe("Acme");
      expect(home.layout[0]!.settings?.logoText).toBeUndefined();
      // The homepage itself is unchanged; the pending header is reported for
      // the site, since publishing any page takes it live.
      expect(home.status).toBe("published");
      expect(home.sharedWidgetsHaveChanges).toBe(true);

      const publishPermissionDenied = await dispatch(runtime, {
        method: "POST",
        path: `/v1/school/website/pages/${pageId}/publish`,
        headers: {
          cookie: world.member.sessionCookie,
          "x-school-id": world.schoolA.publicId,
        },
      });
      expect(publishPermissionDenied.status).toBe(403);

      const published = await admin(
        "POST",
        `/v1/school/website/pages/${pageId}/publish`,
      );
      expect(published.body).toMatchObject({ status: "published", title: "About" });
      const publicPage = await publicGet("/v1/public/site/pages?slug=about-us");
      expect(publicPage.status).toBe(200);
      const publicLayout = (publicPage.body as { layout: Widget[] }).layout;
      expect(publicLayout[0]!.settings?.logoText).toBe("Acme");
      const publicHome = await publicGet("/v1/public/site/pages?slug=");
      expect(
        (publicHome.body as { layout: Widget[] }).layout[0]!.settings?.logoText,
      ).toBe("Acme");

      await admin("PATCH", `/v1/school/website/pages/${pageId}`, { title: "Changed" });
      const changed = await admin("GET", `/v1/school/website/pages/${pageId}`);
      expect(changed.body).toMatchObject({ status: "published_with_changes" });
      const discarded = await admin(
        "POST",
        `/v1/school/website/pages/${pageId}/discard-draft`,
      );
      expect(discarded.body).toMatchObject({
        status: "published",
        draftTitle: "About",
      });

      const missingFooter = await admin("PATCH", `/v1/school/website/pages/${pageId}`, {
        layout: [header],
      });
      expect(missingFooter.status).toBe(400);

      // The page builder's lead-capture and support-ticket blocks need backends
      // CourseLit doesn't have, so a page can't use them.
      for (const name of ["email-form", "support-form"]) {
        const unavailable = await admin("PATCH", `/v1/school/website/pages/${pageId}`, {
          layout: [
            header,
            { widgetId: `w-${name}`, name, deletable: true, moveable: true, shared: false },
            footer,
          ],
        });
        expect(unavailable.status).toBe(400);
      }
    } finally {
      await runtime.close();
    }
  });

  it("saves blanks, not the page builder's sample copy, for settings a block leaves out", async () => {
    const { runtime, admin, publicGet } = await setup();
    try {
      const created = await admin("POST", "/v1/school/website/pages", { name: "Bare" });
      const path = `/v1/school/website/pages/${(created.body as { id: string }).id}`;
      const page = (await admin("GET", path)).body as PageBody;
      const block = (name: string, settings?: Record<string, unknown>) => ({
        widgetId: `w-${name}`,
        name,
        deletable: true,
        moveable: true,
        shared: false,
        settings,
      });
      const names = ["hero", "content", "faq", "pricing", "grid", "featured", "marquee"];
      const saved = await admin("PATCH", path, {
        layout: [
          { ...page.draftLayout[0]!, settings: {} },
          block("banner", { title: "Hello", buttonCaption: "Join", buttonAction: "/join" }),
          ...names.map((name) => block(name, { title: "Hello" })),
          block("code-snippet"),
          { ...page.draftLayout.at(-1)!, settings: {} },
        ],
      });
      expect(saved.status).toBe(200);
      await admin("POST", `${path}/publish`);
      const live = await publicGet("/v1/public/site/pages?slug=bare");
      const layout = (live.body as { layout: Widget[] }).layout;
      const settings = (name: string) =>
        layout.find((widget) => widget.name === name)!.settings!;
      expect(settings("banner")).toMatchObject({
        title: "Hello",
        buttonCaption: "Join",
        buttonAction: "/join",
        secondaryButtonCaption: "",
        secondaryButtonAction: "",
      });
      expect(settings("content").body).toEqual({ type: "doc", content: [] });
      expect(settings("pricing").tiers).toEqual([]);
      for (const name of ["faq", "grid", "featured", "marquee"]) {
        expect(settings(name).items).toEqual([]);
      }
      expect(settings("code-snippet").code).toBe("");
      expect(settings("header")).toMatchObject({ links: [], ctaLabel: "" });
      expect(settings("footer").columns).toEqual([]);
      // Left out, so the site shows the school's own copyright.
      expect(settings("footer")).not.toHaveProperty("copyrightText");
    } finally {
      await runtime.close();
    }
  });

  it("refuses a block that doesn't exist, unless the page already has it", async () => {
    const { runtime, admin } = await setup();
    try {
      const created = await admin("POST", "/v1/school/website/pages", { name: "Old" });
      const pageId = (created.body as { id: string }).id;
      const path = `/v1/school/website/pages/${pageId}`;
      const page = (await admin("GET", path)).body as PageBody;
      const layout = (name: string) => [
        page.draftLayout[0]!,
        { widgetId: "w1", name, deletable: true, moveable: true, shared: false },
        page.draftLayout.at(-1)!,
      ];
      const refused = await admin("PATCH", path, { layout: layout("notablock") });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body)).toContain("unknown_page_block");

      // Saved by an older version.
      await runtime.db
        .update(schema.websitePages)
        .set({ draftLayout: layout("courselit-product-banner") })
        .where(eq(schema.websitePages.publicId, pageId));
      const kept = await admin("PATCH", path, {
        layout: layout("courselit-product-banner"),
      });
      expect(kept.status).toBe(200);
      expect((await admin("PATCH", path, { layout: layout("other") })).status).toBe(400);
    } finally {
      await runtime.close();
    }
  });

  it("reports a header or footer only edit once for the site", async () => {
    const { runtime, world, admin } = await setup();
    try {
      const homeId = await pageBySlug(runtime, world, "");
      const homePath = `/v1/school/website/pages/${homeId}`;
      const home = (await admin("GET", homePath)).body as PageBody;
      expect(home).toMatchObject({ status: "published", sharedWidgetsHaveChanges: false });
      const created = await admin("POST", "/v1/school/website/pages", {
        name: "Unpublished",
      });
      const unpublishedId = (created.body as { id: string }).id;
      const [header, ...rest] = home.draftLayout;
      const body = rest.slice(0, -1);
      const footer = rest.at(-1)!;
      const withFooter = (settings: Record<string, unknown>) => ({
        layout: [header, ...body, { ...footer, settings }],
      });

      // The builder fills in block defaults when the editor opens and saves
      // them; that alone is not a change.
      const opened = await admin(
        "PATCH",
        homePath,
        withFooter({ showThemeSwitcher: true, ...footer.settings }),
      );
      expect(opened.body).toMatchObject({ sharedWidgetsHaveChanges: false });

      const edited = await admin(
        "PATCH",
        homePath,
        withFooter({ ...footer.settings, copyrightText: "© Acme" }),
      );
      // The page's own status is unchanged; the edit is a site-wide flag.
      expect(edited.body).toMatchObject({
        status: "published",
        sharedWidgetsHaveChanges: true,
      });
      const listed = (await admin("GET", "/v1/school/website/pages")).body as {
        items: { id: string; status: string; sharedWidgetsHaveChanges?: boolean }[];
      };
      const listedItem = (id: string) => listed.items.find((item) => item.id === id);
      expect(listedItem(homeId)).toMatchObject({
        status: "published",
        sharedWidgetsHaveChanges: true,
      });
      expect(listedItem(unpublishedId)?.status).toBe("draft");

      const discarded = await admin("POST", `${homePath}/discard-draft`);
      expect(discarded.body).toMatchObject({ sharedWidgetsHaveChanges: false });
      const discardedFooter = (discarded.body as PageBody).draftLayout.at(-1)!;
      expect(discardedFooter.settings?.copyrightText).toBeUndefined();

      await admin(
        "PATCH",
        homePath,
        withFooter({ ...footer.settings, copyrightText: "© Acme" }),
      );
      const published = await admin("POST", `${homePath}/publish`);
      expect(published.body).toMatchObject({
        status: "published",
        sharedWidgetsHaveChanges: false,
      });
    } finally {
      await runtime.close();
    }
  });

  it("reserves every top-level storefront route (#1304)", () => {
    const routes = readdirSync(
      new URL("../../storefront/app/schools/[schoolId]/", import.meta.url),
      { withFileTypes: true },
    )
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      // Route groups and the catch-all have no address, and a page's never has a dot.
      .filter((name) => !/[([.]/.test(name));
    expect(routes).toContain("events");
    expect(routes.filter((name) => !RESERVED_PAGE_SLUGS.has(name))).toEqual([]);
  });

  it("keeps page slugs out of product, community, and system routes", async () => {
    const { runtime, admin } = await setup();
    try {
      const created = await admin("POST", "/v1/school/website/pages", { name: "Blog" });
      expect(created.body).toMatchObject({ slug: "blog-2" });
      const events = await admin("POST", "/v1/school/website/pages", { name: "Events" });
      expect(events.body).toMatchObject({ slug: "events-2" });
      const pageId = (created.body as { id: string }).id;

      for (const slug of ["seed-product", "community", "terms"]) {
        const taken = await admin("PATCH", `/v1/school/website/pages/${pageId}`, {
          slug,
        });
        expect(taken.status).toBe(409);
      }
      const renamed = await admin("PATCH", `/v1/school/website/pages/${pageId}`, {
        slug: "Our Story",
      });
      expect(renamed.body).toMatchObject({ slug: "our-story" });

      const product = await admin("POST", "/v1/products", {
        title: "Our story",
        kind: "course",
        slug: "our-story",
      });
      expect(product.status).toBe(409);
    } finally {
      await runtime.close();
    }
  });

  it("titles the public site with the school's name when no site title is set", async () => {
    const { runtime, world } = await setup();
    try {
      const [school] = await runtime.db
        .select({ name: schema.schools.name })
        .from(schema.schools)
        .where(eq(schema.schools.id, world.schoolA.id));
      for (const title of [null, "", "   "]) {
        await runtime.db
          .update(schema.websiteSettings)
          .set({ title })
          .where(eq(schema.websiteSettings.schoolId, world.schoolA.id));
        const response = await dispatch(runtime, {
          method: "GET",
          path: `/v1/public/${world.schoolA.publicId}/site/settings`,
          headers: {},
        });
        expect(response.status).toBe(200);
        expect((response.body as { title: string | null }).title).toBe(school!.name);
      }
    } finally {
      await runtime.close();
    }
  });

  it("selects the school from the path and ignores the request host", async () => {
    const { runtime, world } = await setup();
    const titleOf = async (schoolPublicId: string, headers: Record<string, string>) => {
      const response = await dispatch(runtime, {
        method: "GET",
        path: `/v1/public/${schoolPublicId}/site/settings`,
        headers,
      });
      expect(response.status).toBe(200);
      return (response.body as { title: string | null }).title;
    };
    try {
      for (const [school, title] of [
        [world.schoolA, "School A"],
        [world.schoolB, "School B"],
      ] as const) {
        await runtime.db
          .update(schema.websiteSettings)
          .set({ title })
          .where(eq(schema.websiteSettings.schoolId, school.id));
      }
      // Internal service hosts, the public API origin, and even another
      // school's host never change which school a public route serves.
      const hostHeaders: Array<Record<string, string>> = [
        { host: "courselit-api:4000" },
        { host: "api.courselit.app" },
        { host: "school-a.localhost:3001" },
        {
          "x-forwarded-host": "school-a.localhost:3001",
          "x-school-id": world.schoolA.publicId,
        },
      ];
      for (const headers of hostHeaders) {
        expect(await titleOf(world.schoolB.publicId, headers)).toBe("School B");
      }
      expect(
        await titleOf(world.schoolA.publicId, { host: "courselit-api:4000" }),
      ).toBe("School A");

      // Unknown schools, subdomains, and hostnames are not school ids.
      for (const schoolKey of ["sch_unknown", "school-a", "school-a.localhost"]) {
        const response = await dispatch(runtime, {
          method: "GET",
          path: `/v1/public/${schoolKey}/site/settings`,
          headers: { host: "school-a.localhost:3001" },
        });
        expect(response.status).toBe(404);
      }
      // The old host-selected routes are gone.
      const legacy = await dispatch(runtime, {
        method: "GET",
        path: "/v1/public/site/settings",
        headers: { host: "school-a.localhost:3001" },
      });
      expect(legacy.status).toBe(404);
    } finally {
      await runtime.close();
    }
  });

  it("hides sales pages of unpublished products from the storefront", async () => {
    const { runtime, world, publicGet } = await setup();
    try {
      expect((await publicGet("/v1/public/site/pages?slug=seed-product")).status).toBe(
        404,
      );
      await runtime.db
        .update(schema.products)
        .set({ status: "published" })
        .where(eq(schema.products.publicId, world.noteA.publicId));
      expect((await publicGet("/v1/public/site/pages?slug=seed-product")).status).toBe(
        200,
      );
      expect((await publicGet("/v1/public/site/pages?slug=community")).status).toBe(
        200,
      );
    } finally {
      await runtime.close();
    }
  });

  it("refuses a site title made only of spaces (#1345)", async () => {
    const { runtime, admin } = await setup();
    try {
      const path = "/v1/school/website/branding";
      const refused = await admin("PATCH", path, { title: "   " });
      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({ details: { reason: "invalid_title" } });
      for (const title of ["Inkwell", "", null]) {
        const saved = await admin("PATCH", path, { title });
        expect(saved.status).toBe(200);
        expect(saved.body).toMatchObject({ title });
      }
    } finally {
      await runtime.close();
    }
  });

  it("serves branding, themes, and code injection to the storefront", async () => {
    const { runtime, world, admin, publicGet, clock } = await setup();
    try {
      const now = clock.now();
      await runtime.db.insert(schema.schoolHosts).values({
        id: crypto.randomUUID(),
        schoolId: world.schoolA.id,
        hostname: "learn.example.com",
        kind: "custom",
        verificationStatus: "verified",
        verificationToken: null,
        verifiedAt: now,
        isPrimary: false,
        createdAt: now,
        updatedAt: now,
      });
      const theme = await admin("POST", "/v1/school/website/branding/themes", {
        name: "Brand",
        style: { primary: "#112233" },
      });
      expect(theme.status).toBe(201);
      const themeId = (theme.body as { themeId: string }).themeId;
      for (const shadowSm of ["</style>", "none} body {"]) {
        const style = { colors: { light: { shadowSm } } };
        const path = "/v1/school/website/branding/themes";
        expect((await admin("POST", path, { name: "Bad", style })).status).toBe(400);
        expect((await admin("PATCH", `${path}/${themeId}`, { style })).status).toBe(400);
      }
      const unknownTheme = await admin("PATCH", "/v1/school/website/branding", {
        themeId: "thm_missing",
      });
      expect(unknownTheme.status).toBe(400);
      const branding = await admin("PATCH", "/v1/school/website/branding", {
        title: "School A",
        subtitle: "Learn together",
        themeId,
      });
      expect(branding.body).toMatchObject({ title: "School A", themeId });

      const settings = await publicGet("/v1/public/site/settings");
      expect(settings.body).toMatchObject({
        title: "School A",
        subtitle: "Learn together",
        themeId,
        theme: { primary: "#112233" },
        codeSnippets: [],
        canonicalHost: "learn.example.com",
        // Local setups add `STOREFRONT_PORT`.
        siteOrigin: storefrontOriginForHost("learn.example.com"),
      });

      await admin("PATCH", "/v1/school/website/branding", { themeId: "classic" });
      expect((await publicGet("/v1/public/site/settings")).body).toMatchObject({
        themeId: "classic",
        theme: null,
      });
    } finally {
      await runtime.close();
    }
  });

  it("tells the storefront when learners have something to sign in to", async () => {
    const { runtime, world, admin, publicGet } = await setup();
    const setCommunityLive = (enabled: boolean) =>
      runtime.db
        .update(schema.communities)
        .set({ enabled })
        .where(eq(schema.communities.schoolId, world.schoolA.id));
    const hasPublishedOffers = async () =>
      ((await publicGet("/v1/public/site/settings")).body as { hasPublishedOffers: boolean })
        .hasPublishedOffers;
    try {
      expect(await hasPublishedOffers()).toBe(false);

      // The school's community (seeded switched off) counts only while it is live.
      await setCommunityLive(true);
      expect(await hasPublishedOffers()).toBe(true);
      await setCommunityLive(false);
      expect(await hasPublishedOffers()).toBe(false);

      // A draft product doesn't count; a published one does even when hidden,
      // because it is still sold through direct links.
      const product = await admin("POST", "/v1/products", {
        title: "Hidden course",
        kind: "course",
      });
      const productId = (product.body as { id: string }).id;
      expect(await hasPublishedOffers()).toBe(false);
      await admin("POST", `/v1/products/${productId}/plans`, {
        name: "Free access",
        kind: "free",
        amountMinor: 0,
      });
      await ensureLiveLesson(runtime, productId);
      const published = await admin("PATCH", `/v1/products/${productId}`, {
        status: "published",
        privacy: "unlisted",
      });
      expect(published.status).toBe(200);
      expect(await hasPublishedOffers()).toBe(true);
    } finally {
      await runtime.close();
    }
  });

  it("saves the learner language and serves it to the storefront", async () => {
    const { runtime, world, admin, publicGet } = await setup();
    const publicLocale = async () =>
      ((await publicGet("/v1/public/site/settings")).body as { locale: string }).locale;
    try {
      expect(await publicLocale()).toBe("en");

      const updated = await admin("PATCH", `/v1/schools/${world.schoolA.publicId}`, {
        locale: "pt-BR",
      });
      expect(updated.status).toBe(200);
      expect(updated.body).toMatchObject({ locale: "pt-BR" });
      expect(await publicLocale()).toBe("pt-BR");

      // Only the supported codes are accepted, and nothing changes.
      for (const locale of ["hi", "pt", "en-US", "", "../en"]) {
        const rejected = await admin("PATCH", `/v1/schools/${world.schoolA.publicId}`, {
          locale,
        });
        expect(rejected.status).toBe(400);
      }
      expect(await publicLocale()).toBe("pt-BR");

      // A value the contract never allowed (an import from the classic app)
      // is read as the closest supported language, else English.
      for (const [stored, served] of [
        ["es-MX", "es"],
        ["hi", "en"],
      ] as const) {
        await runtime.db
          .update(schema.schools)
          .set({ locale: stored })
          .where(eq(schema.schools.id, world.schoolA.id));
        expect(await publicLocale()).toBe(served);
      }
    } finally {
      await runtime.close();
    }
  });

  it("saves the school's time zone as a canonical IANA zone", async () => {
    const { runtime, world, admin } = await setup();
    const schoolZone = async () => {
      const list = await admin("GET", "/v1/schools");
      const items = (list.body as { items: Array<{ id: string; timeZone: string | null }> })
        .items;
      return items.find((item) => item.id === world.schoolA.publicId)?.timeZone;
    };
    try {
      // Unset until the team picks one; the admin then offers the browser's zone.
      expect(await schoolZone()).toBeNull();

      const updated = await admin("PATCH", `/v1/schools/${world.schoolA.publicId}`, {
        timeZone: "asia/kolkata",
      });
      expect(updated.status).toBe(200);
      expect(updated.body).toMatchObject({ timeZone: "Asia/Kolkata" });
      expect(await schoolZone()).toBe("Asia/Kolkata");

      // Only IANA zones; a bare offset or an unknown name changes nothing.
      for (const timeZone of ["Mars/Olympus", "+05:30", "", null]) {
        const rejected = await admin("PATCH", `/v1/schools/${world.schoolA.publicId}`, {
          timeZone,
        });
        expect(rejected.status).toBe(400);
      }
      expect(await schoolZone()).toBe("Asia/Kolkata");
    } finally {
      await runtime.close();
    }
  });

  it("serves the school's search settings and sitemap to the storefront", async () => {
    const { runtime, world, admin, publicGet } = await setup();
    const sitemap = async () =>
      (await publicGet("/v1/public/site/sitemap")).body as Record<
        "pages" | "products" | "communities" | "blogPosts",
        Array<{ slug: string }>
      >;
    const slugs = (entries: Array<{ slug: string }>) => entries.map((entry) => entry.slug);
    try {
      // AI training crawlers are blocked by default; the site is searchable.
      expect((await publicGet("/v1/public/site/settings")).body).toMatchObject({
        hideFromSearch: false,
        blockAiTraining: true,
      });
      const updated = await admin("PATCH", `/v1/schools/${world.schoolA.publicId}`, {
        hideFromSearch: true,
        blockAiTraining: false,
      });
      expect(updated.status).toBe(200);
      expect(updated.body).toMatchObject({ hideFromSearch: true, blockAiTraining: false });
      expect((await publicGet("/v1/public/site/settings")).body).toMatchObject({
        hideFromSearch: true,
        blockAiTraining: false,
      });

      // Only the published homepage, nothing unpublished or switched off.
      expect(await sitemap()).toEqual({
        pages: [expect.objectContaining({ slug: "" })],
        products: [],
        communities: [],
        blogPosts: [],
      });

      // Published public products and live communities are listed; an
      // unlisted product isn't, and neither is a sales page kept from search.
      await runtime.db
        .update(schema.products)
        .set({ status: "published", privacy: "public" })
        .where(eq(schema.products.publicId, world.noteA.publicId));
      await runtime.db
        .update(schema.communities)
        .set({ enabled: true })
        .where(eq(schema.communities.schoolId, world.schoolA.id));
      let listed = await sitemap();
      expect(slugs(listed.products)).toEqual(["seed-product"]);
      expect(slugs(listed.communities)).toEqual(["community"]);
      expect(listed.products[0]).toMatchObject({ title: expect.any(String) });
      expect((await sitemap()).pages[0]).toMatchObject({ slug: "", title: "Homepage" });

      await runtime.db
        .update(schema.products)
        .set({ privacy: "unlisted" })
        .where(eq(schema.products.publicId, world.noteA.publicId));
      await runtime.db
        .update(schema.websitePages)
        .set({ robotsAllowed: false })
        .where(eq(schema.websitePages.slug, "community"));
      listed = await sitemap();
      expect(listed.products).toEqual([]);
      expect(listed.communities).toEqual([]);
    } finally {
      await runtime.close();
    }
  });

  it("drafts, publishes, and serves blog posts with their author", async () => {
    const { runtime, admin, publicGet } = await setup();
    try {
      const created = await admin("POST", "/v1/school/website/blogs", {
        title: "Hello world",
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ slug: "hello-world", status: "draft" });
      const blogId = (created.body as { id: string }).id;

      await admin("PATCH", `/v1/school/website/blogs/${blogId}`, {
        excerpt: "First post",
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
        },
        meta: { tags: ["news"] },
      });
      expect((await publicGet("/v1/public/site/blogs")).body).toEqual({
        items: [],
        total: 0,
      });

      const published = await admin(
        "POST",
        `/v1/school/website/blogs/${blogId}/publish`,
      );
      expect(published.body).toMatchObject({
        status: "published",
        title: "Hello world",
      });
      const article = await publicGet("/v1/public/site/blogs/hello-world");
      expect(article.body).toMatchObject({
        blogId,
        slug: "hello-world",
        title: "Hello world",
        excerpt: "First post",
        meta: { tags: ["news"] },
        author: { name: expect.any(String) },
      });

      await admin("PATCH", `/v1/school/website/blogs/${blogId}`, { title: "Edited" });
      expect(
        (await admin("GET", `/v1/school/website/blogs/${blogId}`)).body,
      ).toMatchObject({
        status: "published_with_changes",
        draftTitle: "Edited",
        title: "Hello world",
      });
      const discarded = await admin(
        "POST",
        `/v1/school/website/blogs/${blogId}/discard-draft`,
      );
      expect(discarded.body).toMatchObject({
        status: "published",
        draftTitle: "Hello world",
      });
      expect((await publicGet("/v1/public/site/blogs")).body).toMatchObject({
        total: 1,
      });

      // Unpublishing takes the post off the site and keeps the writing as a
      // draft, including edits made since publishing.
      await admin("PATCH", `/v1/school/website/blogs/${blogId}`, { title: "Revised" });
      const unpublished = await admin(
        "POST",
        `/v1/school/website/blogs/${blogId}/unpublish`,
      );
      expect(unpublished.status).toBe(200);
      expect(unpublished.body).toMatchObject({
        status: "draft",
        draftTitle: "Revised",
        publishedAt: null,
      });
      expect((await publicGet("/v1/public/site/blogs")).body).toEqual({
        items: [],
        total: 0,
      });
      expect((await publicGet("/v1/public/site/blogs/hello-world")).status).toBe(404);
      // Unpublishing a draft is harmless, and publishing again restores it.
      expect(
        (await admin("POST", `/v1/school/website/blogs/${blogId}/unpublish`)).body,
      ).toMatchObject({ status: "draft" });
      expect(
        (await admin("POST", `/v1/school/website/blogs/${blogId}/publish`)).body,
      ).toMatchObject({ status: "published", title: "Revised" });
      expect((await publicGet("/v1/public/site/blogs")).body).toMatchObject({
        total: 1,
      });
    } finally {
      await runtime.close();
    }
  });

  it("refuses to publish a blog post without content (#1346)", async () => {
    const { runtime, admin, publicGet } = await setup();
    try {
      const created = await admin("POST", "/v1/school/website/blogs", { title: "Bare" });
      const path = `/v1/school/website/blogs/${(created.body as { id: string }).id}`;
      const refused = await admin("POST", `${path}/publish`);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({
        code: "conflict",
        details: { reason: "blog_content_required" },
      });
      expect((await publicGet("/v1/public/site/blogs/bare")).status).toBe(404);

      // An image on its own is content.
      await admin("PATCH", path, {
        content: { type: "doc", content: [{ type: "image", attrs: {} }] },
      });
      expect((await admin("POST", `${path}/publish`)).status).toBe(200);
      expect((await publicGet("/v1/public/site/blogs/bare")).status).toBe(200);
    } finally {
      await runtime.close();
    }
  });

  it("protects library media used by page and blog drafts", async () => {
    const { runtime, world, admin, clock } = await setup();
    try {
      const now = clock.now();
      const mediaId = crypto.randomUUID();
      await runtime.db.insert(schema.media).values({
        id: mediaId,
        publicId: "med_page_image",
        schoolId: world.schoolA.id,
        mediaLitId: "ml_page_image",
        canonicalUrl: "https://cdn.example.com/page.png",
        fileName: "page.png",
        mimeType: "image/png",
        byteSize: 10,
        kind: "image",
        accessPolicy: "public",
        createdAt: now,
        updatedAt: now,
      });
      const homeId = await pageBySlug(runtime, world, "");
      const home = (await admin("GET", `/v1/school/website/pages/${homeId}`))
        .body as PageBody;
      await admin("PATCH", `/v1/school/website/pages/${homeId}`, {
        layout: [
          home.draftLayout[0],
          {
            widgetId: "hero-image",
            name: "hero",
            deletable: true,
            moveable: true,
            shared: false,
            settings: {
              media: {
                mediaId: "med_page_image",
                url: "https://cdn.example.com/page.png",
              },
              unsplash: { url: "https://images.unsplash.com/photo-1" },
            },
          },
          home.draftLayout.at(-1),
        ],
      });
      const references = () =>
        runtime.db
          .select({ resourceType: schema.mediaReferences.resourceType })
          .from(schema.mediaReferences)
          .where(eq(schema.mediaReferences.mediaId, mediaId));
      expect(await references()).toEqual([{ resourceType: "website_page" }]);

      const blog = await admin("POST", "/v1/school/website/blogs", { title: "Images" });
      const blogId = (blog.body as { id: string }).id;
      await admin("PATCH", `/v1/school/website/blogs/${blogId}`, {
        content: {
          type: "doc",
          content: [
            { type: "image", attrs: { src: "https://cdn.example.com/page.png" } },
          ],
        },
      });
      expect((await references()).map((row) => row.resourceType).sort()).toEqual([
        "blog_artwork",
        "website_page",
      ]);

      // Discarding the unpublished page draft drops the page's reference.
      await admin("POST", `/v1/school/website/pages/${homeId}/discard-draft`);
      expect(await references()).toEqual([{ resourceType: "blog_artwork" }]);
    } finally {
      await runtime.close();
    }
  });

  it("deletes pages and blogs and the media only they used", async () => {
    const deletedAssets: string[] = [];
    let failDeletes = false;
    const mediaLit = new (class extends MemoryMediaLitClient {
      override async deleteAsset(input: { schoolId: string; mediaLitId: string }) {
        if (failDeletes) throw new Error("media service unavailable");
        deletedAssets.push(input.mediaLitId);
      }
      override async getAsset(input: { schoolId: string; mediaLitId: string }) {
        return {
          mediaLitId: input.mediaLitId,
          group: input.schoolId,
          canonicalUrl: `https://cdn.example.com/${input.mediaLitId}`,
          thumbnailUrl: null,
          fileName: input.mediaLitId,
          mimeType: "image/png",
          byteSize: 10,
          width: null,
          height: null,
        };
      }
    })();
    const { runtime, world, admin, clock } = await setup({ mediaLit });
    try {
      const addMedia = async (name: string) => {
        const id = crypto.randomUUID();
        const now = clock.now();
        await runtime.db.insert(schema.media).values({
          id,
          publicId: `med_${name}`,
          schoolId: world.schoolA.id,
          mediaLitId: `ml_${name}`,
          canonicalUrl: `https://cdn.example.com/${name}.png`,
          fileName: `${name}.png`,
          mimeType: "image/png",
          byteSize: 10,
          kind: "image",
          accessPolicy: "public",
          createdAt: now,
          updatedAt: now,
        });
        return id;
      };
      const shared = await addMedia("shared");
      const pageOnly = await addMedia("page_only");
      const blogOnly = await addMedia("blog_only");
      const unused = await addMedia("unused");
      const exists = async (id: string) =>
        (await runtime.db.select().from(schema.media).where(eq(schema.media.id, id)))
          .length === 1;

      const created = await admin("POST", "/v1/school/website/pages", {
        name: "Gallery",
      });
      const pageId = (created.body as { id: string; deletable: boolean }).id;
      expect(created.body).toMatchObject({ deletable: true });
      const page = (await admin("GET", `/v1/school/website/pages/${pageId}`))
        .body as PageBody;
      await admin("PATCH", `/v1/school/website/pages/${pageId}`, {
        layout: [
          page.draftLayout[0],
          {
            widgetId: "gallery",
            name: "grid",
            deletable: true,
            moveable: true,
            shared: false,
            settings: {
              items: [
                { media: { mediaId: "med_shared" } },
                { media: { mediaId: "med_page_only" } },
              ],
            },
          },
          page.draftLayout.at(-1),
        ],
      });
      const blog = await admin("POST", "/v1/school/website/blogs", { title: "Photos" });
      const blogId = (blog.body as { id: string }).id;
      await admin("PATCH", `/v1/school/website/blogs/${blogId}`, {
        content: {
          type: "doc",
          content: [
            { type: "image", attrs: { src: "https://cdn.example.com/shared.png" } },
            { type: "image", attrs: { src: "https://cdn.example.com/blog_only.png" } },
          ],
        },
      });

      // The home page and sales pages stay.
      const homeId = await pageBySlug(runtime, world, "");
      const home = await admin("DELETE", `/v1/school/website/pages/${homeId}`);
      expect(home.status).toBe(409);
      expect(home.body).toMatchObject({ details: { reason: "page_not_deletable" } });

      // The blog goes with the media only it used; the page keeps the shared one.
      expect((await admin("DELETE", `/v1/school/website/blogs/${blogId}`)).status).toBe(
        204,
      );
      expect((await admin("GET", `/v1/school/website/blogs/${blogId}`)).status).toBe(
        404,
      );
      expect(deletedAssets).toEqual(["ml_blog_only"]);
      expect(await exists(blogOnly)).toBe(false);
      expect(await exists(shared)).toBe(true);

      const pageReferences = await runtime.db
        .select({ mediaId: schema.mediaReferences.mediaId })
        .from(schema.mediaReferences)
        .where(eq(schema.mediaReferences.resourceType, "website_page"));
      expect(pageReferences.map((row) => row.mediaId)).toEqual(
        expect.arrayContaining([shared, pageOnly]),
      );

      // An asset the media service cannot delete stays in the library.
      failDeletes = true;
      expect((await admin("DELETE", `/v1/school/website/pages/${pageId}`)).status).toBe(
        204,
      );
      expect((await admin("GET", `/v1/school/website/pages/${pageId}`)).status).toBe(
        404,
      );
      expect(await exists(shared)).toBe(true);
      expect(await exists(pageOnly)).toBe(true);
      const [kept] = await runtime.db
        .select({ status: schema.media.status })
        .from(schema.media)
        .where(eq(schema.media.id, shared));
      expect(kept).toEqual({ status: "active" });

      // Media nothing referenced is never touched.
      expect(await exists(unused)).toBe(true);
      const audit = await runtime.db
        .select({ action: schema.auditEvents.action })
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.schoolId, world.schoolA.id));
      expect(audit.map((row) => row.action)).toEqual(
        expect.arrayContaining([
          "blog_post.deleted",
          "website_page.deleted",
          "media.deleted",
        ]),
      );
    } finally {
      await runtime.close();
    }
  });

  it("logs publishing pages and posts and theme changes (#1162)", async () => {
    const { runtime, world, admin } = await setup();
    try {
      const termsId = await pageBySlug(runtime, world, "terms");
      expect(
        (await admin("POST", `/v1/school/website/pages/${termsId}/publish`)).status,
      ).toBe(200);
      const blog = await admin("POST", "/v1/school/website/blogs", { title: "News" });
      const blogId = (blog.body as { id: string }).id;
      await admin("PATCH", `/v1/school/website/blogs/${blogId}`, {
        content: { type: "doc", content: [{ type: "image", attrs: {} }] },
      });
      expect(
        (await admin("POST", `/v1/school/website/blogs/${blogId}/publish`)).status,
      ).toBe(200);
      const theme = await admin("POST", "/v1/school/website/branding/themes", {
        name: "Terminal (custom)",
        style: {},
      });
      expect(theme.status).toBe(201);
      const themeId = (theme.body as { themeId: string }).themeId;
      expect(
        (
          await admin("PATCH", `/v1/school/website/branding/themes/${themeId}`, {
            name: "Terminal 2",
          })
        ).status,
      ).toBe(200);
      expect(
        (await admin("PATCH", "/v1/school/website/branding", { themeId })).status,
      ).toBe(200);
      // A change that fails is not logged.
      expect(
        (await admin("POST", "/v1/school/website/blogs/blog_missing/publish")).status,
      ).toBe(404);

      const audit = await runtime.db
        .select({
          action: schema.auditEvents.action,
          resourceType: schema.auditEvents.resourceType,
          resourceId: schema.auditEvents.resourceId,
          actorId: schema.auditEvents.actorId,
        })
        .from(schema.auditEvents)
        .where(eq(schema.auditEvents.schoolId, world.schoolA.id));
      const logged = audit
        .filter((row) => /^(website_|blog_post)/.test(row.action))
        .map((row) => [row.action, row.resourceType, row.resourceId, row.actorId]);
      expect(logged).toEqual([
        ["website_page.published", "website_page", termsId, world.owner.id],
        ["blog_post.published", "blog_post", blogId, world.owner.id],
        ["website_theme.created", "website_theme", themeId, world.owner.id],
        ["website_theme.updated", "website_theme", themeId, world.owner.id],
        ["website_branding.updated", "school", world.schoolA.publicId, world.owner.id],
      ]);
    } finally {
      await runtime.close();
    }
  });
});

describe("hasRichTextContent", () => {
  const doc = (...content: unknown[]) => ({ type: "doc", content });
  const text = (value: string) => ({ type: "text", text: value });

  it.each([
    ["nothing", null],
    ["no blocks", {}],
    ["an empty document", doc()],
    ["an empty paragraph", doc({ type: "paragraph" })],
    ["only spaces", doc({ type: "paragraph", content: [text(" \u00a0\n")] })],
    ["only line breaks", doc({ type: "paragraph", content: [{ type: "hardBreak" }] })],
    [
      "an empty list",
      doc({
        type: "bulletList",
        content: [{ type: "listItem", content: [{ type: "paragraph" }] }],
      }),
    ],
  ])("is false for %s", (_name, content) => {
    expect(hasRichTextContent(content)).toBe(false);
  });

  it.each([
    ["text", doc({ type: "paragraph" }, { type: "heading", content: [text("Hi")] })],
    ["an image", doc({ type: "image", attrs: { src: "/a.png" } }, { type: "paragraph" })],
    ["an embed", doc({ type: "youtube", attrs: { src: "https://youtu.be/x" } })],
    ["an inline image", doc({ type: "paragraph", content: [{ type: "image" }] })],
  ])("is true for %s", (_name, content) => {
    expect(hasRichTextContent(content)).toBe(true);
  });
});
