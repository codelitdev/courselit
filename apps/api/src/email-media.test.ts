import { afterEach, describe, expect, it } from "bun:test";
import { uuidv7 } from "@codelitdev/platform";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { createSchool } from "./schools.js";
import { seedWorld } from "./seed.js";
import {
  createSequence,
  createTemplate,
  deleteSequence,
  deleteSequenceEmail,
  deleteTemplate,
  duplicateTemplate,
  updateSequenceEmail,
  updateTemplate,
} from "./sendlit-service.js";
import {
  jsonResponse,
  sendLitEmail,
  sendLitSequence,
  sendLitTemplate,
} from "./sendlit-test-support.js";
import { encryptIntegrationSecret } from "./utils/integration-secrets.js";

const urlOf = (name: string) => `https://media.test/assets/${name}.webp`;
const withImages = (...srcs: string[]) => ({
  style: {},
  meta: {},
  content: srcs.map((src) => ({ blockType: "image", settings: { src, alt: "Image" } })),
});

describe("library files used in emails", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  async function setup() {
    process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
    process.env.INTEGRATIONS_ENCRYPTION_KEY =
      "test-secret-that-is-at-least-thirty-two-characters";
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    const world = await seedWorld(runtime, clock);
    const created = await createSchool(
      runtime.db,
      {
        name: "Acme School",
        subdomain: "acme-school",
        locale: "en",
        currency: "USD",
        principalId: world.owner.id,
        requestId: "req-1",
      },
      clock,
    );
    if (!created.ok) throw new Error("School creation failed");
    const [school] = await runtime.db
      .select()
      .from(schema.schools)
      .where(eq(schema.schools.publicId, created.value.id));
    const schoolId = school!.id;
    await runtime.db
      .update(schema.schoolIntegrations)
      .set({
        status: "ready",
        remoteTeamId: "team_acme_1",
        encryptedTeamKey: encryptIntegrationSecret("sl_mock_team_key"),
        server: "http://127.0.0.1:4101",
      })
      .where(
        and(
          eq(schema.schoolIntegrations.schoolId, schoolId),
          eq(schema.schoolIntegrations.provider, "sendlit"),
        ),
      );
    const now = clock.now();
    await runtime.db.insert(schema.media).values(
      ["one", "two"].map((name) => ({
        id: uuidv7(clock),
        publicId: `med_${name}`,
        schoolId,
        mediaLitId: `ml_${name}`,
        canonicalUrl: urlOf(name),
        fileName: `${name}.webp`,
        mimeType: "image/webp",
        byteSize: 10,
        kind: "image" as const,
        accessPolicy: "public" as const,
        createdBy: world.owner.id,
        createdAt: now,
        updatedAt: now,
      })),
    );

    /** What the mail service answers with; `refuse` makes it fail. */
    const mail = { content: withImages(), refuse: false };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (mail.refuse) return jsonResponse({ error: "no" }, 400);
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      if (url.includes("/templates")) {
        const templateId = url.includes("/duplicate") ? "tmpl_2" : "tmpl_1";
        return jsonResponse(sendLitTemplate({ templateId, content: mail.content }));
      }
      return jsonResponse(
        sendLitSequence({
          emailsOrder: ["em_1"],
          emails: [sendLitEmail({ content: mail.content })],
        }),
      );
    }) as typeof fetch;

    const used = async () =>
      (
        await runtime.db
          .select({
            media: schema.media.publicId,
            type: schema.mediaReferences.resourceType,
            email: schema.mediaReferences.resourcePublicId,
          })
          .from(schema.mediaReferences)
          .innerJoin(schema.media, eq(schema.media.id, schema.mediaReferences.mediaId))
          .where(eq(schema.mediaReferences.schoolId, schoolId))
      )
        .map((row) => `${row.type} ${row.email} ${row.media}`)
        .sort();
    return { runtime, clock, schoolId, mail, used };
  }

  it("follows the images of a sequence's email until it is deleted", async () => {
    const { runtime, clock, schoolId, mail, used } = await setup();
    const { db } = runtime;
    try {
      // Started from a template that already has an image.
      mail.content = withImages(urlOf("one"));
      const created = await createSequence(db, schoolId, clock, { type: "broadcast" });
      expect(created.ok).toBe(true);
      expect(await used()).toEqual(["email_content em_1 med_one"]);

      mail.content = withImages(urlOf("two"), "https://images.unsplash.com/photo");
      const save = () =>
        updateSequenceEmail(db, schoolId, clock, "seq_1", "em_1", { content: mail.content });
      expect((await save()).ok).toBe(true);
      expect(await used()).toEqual(["email_content em_1 med_two"]);

      // A refused save or delete changes nothing.
      mail.refuse = true;
      mail.content = withImages();
      expect((await save()).ok).toBe(false);
      expect((await deleteSequence(db, schoolId, clock, "seq_1")).ok).toBe(false);
      expect(await used()).toEqual(["email_content em_1 med_two"]);
      mail.refuse = false;

      expect((await deleteSequenceEmail(db, schoolId, clock, "seq_1", "em_1")).ok).toBe(true);
      expect(await used()).toEqual([]);

      mail.content = withImages(urlOf("one"));
      expect((await save()).ok).toBe(true);
      expect((await deleteSequence(db, schoolId, clock, "seq_1")).ok).toBe(true);
      expect(await used()).toEqual([]);
    } finally {
      await runtime.close();
    }
  });

  it("follows the images of templates and their copies", async () => {
    const { runtime, clock, schoolId, mail, used } = await setup();
    const { db } = runtime;
    try {
      mail.content = withImages(urlOf("one"));
      const content = mail.content as never;
      expect((await createTemplate(db, schoolId, clock, { title: "T", content })).ok).toBe(true);
      expect((await duplicateTemplate(db, schoolId, clock, "tmpl_1")).ok).toBe(true);
      expect(await used()).toEqual([
        "email_content tmpl_1 med_one",
        "email_content tmpl_2 med_one",
      ]);

      mail.content = withImages(urlOf("two"));
      const changed = mail.content as never;
      expect((await updateTemplate(db, schoolId, clock, "tmpl_1", { content: changed })).ok).toBe(true);
      expect((await deleteTemplate(db, schoolId, clock, "tmpl_2")).ok).toBe(true);
      expect(await used()).toEqual(["email_content tmpl_1 med_two"]);
    } finally {
      await runtime.close();
    }
  });
});
