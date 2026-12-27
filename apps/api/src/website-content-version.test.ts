import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { AddressInfo } from "node:net";
import { blockDefaults } from "@frontlit/page-builder/schema";
import { createExpressApp } from "./express-app.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";

type Widget = {
  widgetId: string;
  name: string;
  deletable: boolean;
  moveable: boolean;
  shared: boolean;
  settings?: Record<string, unknown>;
};
type Content = {
  id: string;
  slug: string;
  contentVersion: number;
  draftTitle: string | null;
  draftLayout: Widget[];
  title: string | null;
  status: string;
};
type Response = { status: number; body: Content };

const textDoc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const mismatch = (contentVersion: number) => ({
  status: 409,
  body: {
    code: "conflict",
    details: { reason: "content_version_mismatch", contentVersion },
  },
});

async function setup() {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const headers = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const admin = async (method: string, path: string, body?: unknown) =>
    (await dispatch(runtime, {
      method,
      path: `/v1/school/website/${path}`,
      headers,
      ...(body === undefined ? {} : { body }),
    })) as Response;
  const publicGet = (path: string) =>
    dispatch(runtime, {
      method: "GET",
      path: `/v1/public/${world.schoolA.publicId}/site/${path}`,
      headers: {},
    });
  const create = async (kind: "pages" | "blogs", name: string) => {
    const created = await admin(
      "POST",
      kind,
      kind === "pages" ? { name } : { title: name },
    );
    return `${kind}/${created.body.id}`;
  };
  return { runtime, world, headers, admin, publicGet, create };
}

const textBlock = (alignment: string): Widget => ({
  widgetId: "copy",
  name: "rich-text",
  deletable: true,
  moveable: true,
  shared: false,
  settings: { text: textDoc("Hello"), alignment },
});

let app: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  app = await setup();
});
afterAll(async () => {
  await app.runtime.close();
});

describe.serial.each(["pages", "blogs"] as const)("content version of %s", (kind) => {
  const content = (text: string) =>
    kind === "pages" ? { description: text } : { content: textDoc(text) };

  it("starts at 1 and increases only when the draft changes", async () => {
    const path = await app.create(kind, `Counting ${kind}`);
    expect((await app.admin("GET", path)).body.contentVersion).toBe(1);

    const saved = await app.admin("PATCH", path, {
      ...content("one"),
      expectedContentVersion: 1,
    });
    expect(saved).toMatchObject({ status: 200, body: { contentVersion: 2 } });
    // The same content again, and a new address, aren't changes to the draft.
    expect(
      await app.admin("PATCH", path, { ...content("one"), expectedContentVersion: 2 }),
    ).toMatchObject({ status: 200, body: { contentVersion: 2 } });
    expect(
      await app.admin("PATCH", path, { slug: `moved-${kind}` }),
    ).toMatchObject({ status: 200, body: { contentVersion: 2, slug: `moved-${kind}` } });
  });

  it("refuses a save based on an old version and keeps nothing of it", async () => {
    const path = await app.create(kind, `Stale ${kind}`);
    await app.admin("PATCH", path, { title: "First", expectedContentVersion: 1 });
    expect(
      await app.admin("PATCH", path, {
        title: "Second",
        slug: `second-${kind}`,
        expectedContentVersion: 1,
      }),
    ).toMatchObject(mismatch(2));
    expect((await app.admin("GET", path)).body).toMatchObject({
      draftTitle: "First",
      slug: `stale-${kind}`,
      contentVersion: 2,
    });
  });

  it("saves without a version as before, and still counts the change", async () => {
    const path = await app.create(kind, `Unchecked ${kind}`);
    await app.admin("PATCH", path, { title: "First" });
    expect(await app.admin("PATCH", path, { title: "Second" })).toMatchObject({
      status: 200,
      body: { draftTitle: "Second", contentVersion: 3 },
    });
    // An editor that opened it before those saves is told.
    expect(
      await app.admin("PATCH", path, { title: "Third", expectedContentVersion: 1 }),
    ).toMatchObject(mismatch(3));
  });

  it("lets only one of two simultaneous saves of the same version through", async () => {
    const path = await app.create(kind, `Racing ${kind}`);
    const results = await Promise.all([
      app.admin("PATCH", path, { title: "One", expectedContentVersion: 1 }),
      app.admin("PATCH", path, { title: "Two", expectedContentVersion: 1 }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const won = results.find((result) => result.status === 200)!;
    expect((await app.admin("GET", path)).body).toMatchObject({
      draftTitle: won.body.draftTitle,
      contentVersion: 2,
    });
  });

  it("publishes only the version the editor saw", async () => {
    const path = await app.create(kind, `Publishing ${kind}`);
    await app.admin("PATCH", path, { ...content("one"), title: "Seen" });
    await app.admin("PATCH", path, { title: "Not seen" });
    expect(
      await app.admin("POST", `${path}/publish`, { expectedContentVersion: 2 }),
    ).toMatchObject(mismatch(3));
    expect((await app.admin("GET", path)).body.status).toBe("draft");

    expect(
      await app.admin("POST", `${path}/publish`, { expectedContentVersion: 3 }),
    ).toMatchObject({ status: 200, body: { status: "published", contentVersion: 3 } });
    // Without a body it publishes whatever is there, as before.
    expect((await app.admin("POST", `${path}/publish`)).status).toBe(200);
    expect(
      (await app.admin("POST", `${path}/publish`, { expectedContentVersion: "3" })).status,
    ).toBe(400);
  });

  it("discards only the version the editor saw, and counts as a change", async () => {
    const path = await app.create(kind, `Discarding ${kind}`);
    await app.admin("PATCH", path, { ...content("one"), title: "Live" });
    await app.admin("POST", `${path}/publish`);
    // Nothing to discard changes nothing.
    expect((await app.admin("POST", `${path}/discard-draft`)).body.contentVersion).toBe(2);
    await app.admin("PATCH", path, { title: "Edited" });
    expect(
      await app.admin("POST", `${path}/discard-draft`, { expectedContentVersion: 2 }),
    ).toMatchObject(mismatch(3));
    expect((await app.admin("GET", path)).body.draftTitle).toBe("Edited");
    expect(
      await app.admin("POST", `${path}/discard-draft`, { expectedContentVersion: 3 }),
    ).toMatchObject({ status: 200, body: { draftTitle: "Live", contentVersion: 4 } });
  });

  it("isn't sent to visitors", async () => {
    const path = await app.create(kind, `Public ${kind}`);
    await app.admin("PATCH", path, content("one"));
    await app.admin("POST", `${path}/publish`);
    const live = await app.publicGet(
      kind === "pages" ? "pages?slug=public-pages" : "blogs/public-blogs",
    );
    expect(live.status).toBe(200);
    expect(JSON.stringify(live.body)).not.toContain("contentVersion");
  });
});

describe.serial("content version of page layouts", () => {
  it("ignores the defaults the page builder fills in when a page is opened", async () => {
    const path = await app.create("pages", "Layout");
    const { draftLayout } = (await app.admin("GET", path)).body;
    const [header, footer] = [draftLayout[0]!, draftLayout.at(-1)!];
    const saved = await app.admin("PATCH", path, {
      layout: [header, textBlock("left"), footer],
      expectedContentVersion: 1,
    });
    expect(saved.body.contentVersion).toBe(2);
    const withDefaults = (widget: Widget): Widget => ({
      ...widget,
      settings: {
        ...(blockDefaults as Record<string, Record<string, unknown>>)[widget.name],
        ...widget.settings,
      },
    });
    const filled = saved.body.draftLayout.map(withDefaults);
    expect(filled).not.toEqual(saved.body.draftLayout);
    const reopened = await app.admin("PATCH", path, {
      layout: filled,
      expectedContentVersion: 2,
    });
    expect(reopened).toMatchObject({ status: 200, body: { contentVersion: 2 } });
    const edited = await app.admin("PATCH", path, {
      layout: [header, textBlock("center"), footer],
      expectedContentVersion: 2,
    });
    expect(edited.body.contentVersion).toBe(3);
  });

  it("counts a header change on every page, since the header is shared", async () => {
    const first = await app.create("pages", "Shared first");
    const second = await app.create("pages", "Shared second");
    const open = (await app.admin("GET", second)).body;
    const [header, footer] = [open.draftLayout[0]!, open.draftLayout.at(-1)!];
    const saved = await app.admin("PATCH", first, {
      layout: [{ ...header, settings: { ...header.settings, ctaLabel: "Enroll" } }, footer],
      expectedContentVersion: 1,
    });
    expect(saved).toMatchObject({ status: 200, body: { contentVersion: 2 } });
    // The second page was opened before, so saving it would undo the header.
    expect(
      await app.admin("PATCH", second, {
        layout: [header, textBlock("left"), footer],
        expectedContentVersion: open.contentVersion,
      }),
    ).toMatchObject(mismatch(open.contentVersion + 1));
    expect((await app.admin("GET", second)).body.draftLayout[0]!.settings).toMatchObject({
      ctaLabel: "Enroll",
    });

    // Discarding any page's draft resets the shared header, on every page too.
    await app.admin("POST", `${first}/discard-draft`, { expectedContentVersion: 2 });
    expect((await app.admin("GET", second)).body.contentVersion).toBe(
      open.contentVersion + 2,
    );
  });
});

describe.serial("content version over HTTP", () => {
  it("publishes without a body, and returns the version", async () => {
    const path = await app.create("pages", "Over HTTP");
    const server = createExpressApp(app.runtime).listen(0, "127.0.0.1");
    try {
      await new Promise((resolve) => server.once("listening", resolve));
      const { port } = server.address() as AddressInfo;
      const post = (action: string, body?: unknown) =>
        fetch(`http://127.0.0.1:${port}/v1/school/website/${path}/${action}`, {
          method: "POST",
          headers: {
            ...app.headers,
            origin: "http://localhost:3001",
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      const published = await post("publish");
      expect(published.status).toBe(200);
      expect(await published.json()).toMatchObject({
        status: "published",
        contentVersion: 1,
      });
      expect((await post("discard-draft")).status).toBe(200);
      const stale = await post("publish", { expectedContentVersion: 9 });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject(mismatch(1).body);
    } finally {
      server.close();
    }
  });
});
