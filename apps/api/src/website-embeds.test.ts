import { describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { processPlatformJobs, sweepSchoolLifecycles } from "./sso-jobs.js";
import type { StorefrontCache } from "./storefront-cache.js";
import { buyPlan } from "./test-billing-plan.js";
import { signInLearner } from "./test-learner-auth.js";

const DAY = 86_400_000;
const START = new Date("2026-03-01T00:00:00.000Z");
const quietLogger = { warn() {}, error() {}, info() {} } as never;

type Widget = { widgetId: string; name: string; settings?: Record<string, unknown> };

const block = (widgetId: string, name: string, settings: Record<string, unknown>) => ({
  widgetId,
  name,
  deletable: true,
  moveable: true,
  shared: false,
  settings,
});
const CODE = block("w-code", "embed", {
  contentType: "script",
  content: "<script>window.embedRan=1</script>",
});
const URL_EMBED = block("w-url", "embed", {
  contentType: "url",
  content: "https://www.youtube.com/embed/abc",
});
// The block's default type is a URL, so older ones may not name it.
const UNTYPED = block("w-untyped", "embed", { content: "https://example.com/form" });
const TEXT = block("w-text", "rich-text", { text: { type: "doc", content: [] } });
const BODY = [TEXT, CODE, URL_EMBED, UNTYPED];

async function setup(billingMode: "cloud" | "oss" = "cloud") {
  const cleared: string[] = [];
  const storefrontCache: StorefrontCache = {
    invalidateSchool: (schoolId) => cleared.push(schoolId),
  };
  const clock = freezeRuntimeClock(START);
  const runtime = await createPgliteRuntime({ clock, billingMode, storefrontCache });
  const world = await seedWorld(runtime, clock);
  return { clock, runtime, world, cleared };
}
type Setup = Awaited<ReturnType<typeof setup>>;
type School = Setup["world"]["schoolA"];

async function startTrial(t: Setup, school: School) {
  await t.runtime.db.insert(schema.schoolTrials).values({
    id: uuidv7(t.clock),
    userId: "trial-user",
    normalizedEmail: "trial@example.com",
    schoolId: school.id,
    startedAt: START,
    endsAt: new Date(START.getTime() + 14 * DAY),
  });
}

const staff = (
  t: Setup,
  school: School,
  method: string,
  path: string,
  body?: Record<string, unknown>,
) =>
  dispatch(t.runtime, {
    method,
    path,
    headers: { cookie: t.world.owner.sessionCookie, "x-school-id": school.publicId },
    ...(body ? { body } : {}),
  });

/** Saves and publishes a page holding every kind of embed, through the API. */
async function publishEmbeds(t: Setup, school: School, pageId: string) {
  const path = `/v1/school/website/pages/${pageId}`;
  const page = (await staff(t, school, "GET", path)).body as { draftLayout: Widget[] };
  const [header, footer] = ["header", "footer"].map((name) =>
    page.draftLayout.find((widget) => widget.name === name),
  );
  const saved = await staff(t, school, "PATCH", path, { layout: [header, ...BODY, footer] });
  expect(saved.status).toBe(200);
  expect((await staff(t, school, "POST", `${path}/publish`)).status).toBe(200);
}

async function pageIdOf(t: Setup, school: School, slug: string) {
  const list = await staff(t, school, "GET", "/v1/school/website/pages");
  const items = (list.body as { items: Array<{ id: string; slug: string }> }).items;
  const page = items.find((item) => item.slug === slug);
  if (!page) throw new Error(`no page ${slug}`);
  return page.id;
}

async function newPage(t: Setup, school: School) {
  const created = await staff(t, school, "POST", "/v1/school/website/pages", {
    name: "Offer",
  });
  expect(created.status).toBe(201);
  return created.body as { id: string; slug: string };
}

async function publicPage(
  t: Setup,
  school: School,
  slug: string,
  options: { query?: string; headers?: Record<string, string> } = {},
) {
  const response = await dispatch(t.runtime, {
    method: "GET",
    path: `/v1/public/${school.publicId}/site/pages?slug=${slug}${options.query ?? ""}`,
    headers: options.headers ?? {},
  });
  expect(response.status).toBe(200);
  return response.body as { layout: Widget[] };
}

const embedIds = (layout: Widget[]) =>
  layout.filter((widget) => widget.name === "embed").map((widget) => widget.widgetId);

describe("code embeds on public pages (S25)", () => {
  it("leaves them out during a trial, and keeps URL embeds and other blocks", async () => {
    const t = await setup();
    try {
      const school = t.world.schoolB;
      await startTrial(t, school);
      await publishEmbeds(t, school, await pageIdOf(t, school, ""));
      const offer = await newPage(t, school);
      await publishEmbeds(t, school, offer.id);
      for (const slug of ["", offer.slug]) {
        const page = await publicPage(t, school, slug);
        expect(embedIds(page.layout)).toEqual(["w-url", "w-untyped"]);
        expect(JSON.stringify(page)).not.toContain("embedRan");
        expect(page.layout.map((widget) => widget.name)).toEqual([
          "header",
          "rich-text",
          "embed",
          "embed",
          "footer",
        ]);
        expect(page.layout.find((widget) => widget.widgetId === "w-url")).toEqual(URL_EMBED);
      }
    } finally {
      await t.runtime.close();
    }
  });

  it("leaves them out of a sales page during a trial", async () => {
    const t = await setup();
    try {
      const school = t.world.schoolB;
      await startTrial(t, school);
      const created = await staff(t, school, "POST", "/v1/products", {
        title: "Course",
        kind: "course",
      });
      expect(created.status).toBeLessThan(300);
      const product = created.body as { id: string };
      await t.runtime.db
        .update(schema.products)
        .set({ status: "published" })
        .where(eq(schema.products.publicId, product.id));
      const [row] = await t.runtime.db
        .select({ page: schema.websitePages })
        .from(schema.websitePages)
        .innerJoin(schema.products, eq(schema.products.id, schema.websitePages.productId))
        .where(eq(schema.products.publicId, product.id));
      if (!row) throw new Error("no sales page");
      await publishEmbeds(t, school, row.page.publicId);
      const page = await publicPage(t, school, row.page.slug);
      expect(embedIds(page.layout)).toEqual(["w-url", "w-untyped"]);
    } finally {
      await t.runtime.close();
    }
  });

  it("answers everyone alike: no query, preview flag or owner session brings them back", async () => {
    const t = await setup();
    try {
      const school = t.world.schoolB;
      await startTrial(t, school);
      await publishEmbeds(t, school, await pageIdOf(t, school, ""));
      const owner = await signInLearner(
        t.runtime.db,
        { email: t.world.owner.email, schoolPublicId: school.publicId },
        t.clock,
        "req_test",
      );
      if (!owner.ok) throw new Error("sign-in failed");
      const plain = await publicPage(t, school, "");
      const asOwner = await publicPage(t, school, "", {
        query: "&preview=1&publicCodeInjection=true",
        headers: {
          cookie: `courselit.learner.session=${owner.token}; ${t.world.owner.sessionCookie}`,
        },
      });
      expect(asOwner).toEqual(plain);
      expect(embedIds(asOwner.layout)).not.toContain("w-code");
    } finally {
      await t.runtime.close();
    }
  });

  it("shows them on a paid plan and on a self-hosted server", async () => {
    for (const mode of ["cloud", "oss"] as const) {
      const t = await setup(mode);
      try {
        // School A is on Pro in the seed.
        const school = t.world.schoolA;
        await publishEmbeds(t, school, await pageIdOf(t, school, ""));
        const page = await publicPage(t, school, "");
        expect(embedIds(page.layout)).toEqual(["w-code", "w-url", "w-untyped"]);
        expect(page.layout.find((widget) => widget.widgetId === "w-code")).toEqual(CODE);
      } finally {
        await t.runtime.close();
      }
    }
  });

  it("keeps the saved block, which goes live once the school pays", async () => {
    const t = await setup();
    try {
      const school = t.world.schoolB;
      await startTrial(t, school);
      const pageId = await pageIdOf(t, school, "");
      await publishEmbeds(t, school, pageId);
      await publicPage(t, school, "");

      const [stored] = await t.runtime.db
        .select()
        .from(schema.websitePages)
        .where(
          and(
            eq(schema.websitePages.schoolId, school.id),
            eq(schema.websitePages.slug, ""),
          ),
        );
      expect(embedIds(stored!.layout)).toEqual(["w-code", "w-url", "w-untyped"]);
      expect(embedIds(stored!.draftLayout)).toEqual(["w-code", "w-url", "w-untyped"]);
      const editor = (await staff(t, school, "GET", `/v1/school/website/pages/${pageId}`))
        .body as { layout: Widget[]; draftLayout: Widget[] };
      expect(embedIds(editor.layout)).toContain("w-code");
      expect(embedIds(editor.draftLayout)).toContain("w-code");

      await buyPlan(t.runtime, t.world, school.id, "pro_month");
      expect(embedIds((await publicPage(t, school, "")).layout)).toContain("w-code");
    } finally {
      await t.runtime.close();
    }
  });
});

describe("the storefront cache when a plan changes", () => {
  const run = (t: Setup) =>
    processPlatformJobs(
      t.runtime.db,
      t.runtime.billing.billing,
      t.clock,
      quietLogger,
      "cloud",
      undefined,
      t.runtime.storefrontCache,
    );

  it("is cleared for the school whose plan changed", async () => {
    const t = await setup();
    try {
      await run(t);
      t.cleared.length = 0;
      await buyPlan(t.runtime, t.world, t.world.schoolB.id, "pro_month");
      await run(t);
      expect(new Set(t.cleared)).toEqual(new Set([t.world.schoolB.publicId]));
    } finally {
      await t.runtime.close();
    }
  });

  it("is cleared when a trial runs out with no billing event", async () => {
    const t = await setup();
    try {
      const school = t.world.schoolB;
      await t.runtime.db
        .update(schema.schools)
        .set({ status: "active" })
        .where(eq(schema.schools.id, school.id));
      await startTrial(t, school);
      const sweep = (at: Date) =>
        sweepSchoolLifecycles(
          t.runtime.db,
          t.runtime.billing.billing,
          freezeRuntimeClock(at),
          "cloud",
          undefined,
          t.runtime.storefrontCache,
        );
      await sweep(START);
      expect(t.cleared).not.toContain(school.publicId);
      await sweep(new Date(START.getTime() + 15 * DAY));
      expect(t.cleared).toContain(school.publicId);
    } finally {
      await t.runtime.close();
    }
  });
});
