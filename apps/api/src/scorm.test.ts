import { describe, expect, it } from "bun:test";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { zipSync } from "fflate";
import { scormPackageReady } from "./catalog.js";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./test-learner-auth.js";
import { LEARNER_SESSION_COOKIE } from "./learners.js";
import { type MediaLitClient, MemoryMediaLitClient } from "./media.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { parseScormManifest, scormReportsCompletion } from "./scorm.js";
import { seedWorld } from "./seed.js";
import { uploadIds } from "./test-media.js";
import { ensureLiveLesson } from "./test-live-lesson.js";
import type { AppDb } from "./types.js";

function cookieFrom(headers?: Record<string, string>) {
  const header = headers?.["Set-Cookie"];
  if (!header) throw new Error("missing_set_cookie");
  return header.split(";", 1)[0]!;
}

/** A package in the school's library, stored without uploading one. */
async function addPackage(
  runtime: Awaited<ReturnType<typeof createPgliteRuntime>>,
  world: Awaited<ReturnType<typeof seedWorld>>,
): Promise<string> {
  const now = runtime.clock.now();
  const publicId = createPublicId("med", runtime.clock);
  await runtime.db.insert(schema.media).values({
    id: uuidv7(runtime.clock),
    publicId,
    schoolId: world.schoolA.id,
    mediaLitId: `asset-${publicId}`,
    canonicalUrl: "https://media.test/package.zip",
    fileName: "package.zip",
    mimeType: "application/zip",
    byteSize: 12,
    kind: "other",
    accessPolicy: "private",
    status: "active",
    createdBy: world.owner.id,
    createdAt: now,
    updatedAt: now,
  });
  return publicId;
}

describe("scormPackageReady", () => {
  it("needs the lesson's own package, processed", () => {
    const processed = { mediaId: "med_1", launchUrl: "index.html" };
    expect(scormPackageReady(processed, "med_1")).toBe(true);
    expect(scormPackageReady({ launchUrl: "index.html" }, "med_1")).toBe(true);
    expect(scormPackageReady(processed, null)).toBe(false);
    expect(scormPackageReady({}, "med_1")).toBe(false);
    expect(scormPackageReady({ mediaId: "med_1", launchUrl: "" }, "med_1")).toBe(false);
    // The package was replaced and the new one isn't processed yet.
    expect(scormPackageReady(processed, "med_2")).toBe(false);
  });
});

describe.serial("SCORM runtime", () => {
  it("goes live only with a processed package", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    try {
      const world = await seedWorld(runtime, clock);
      const send = (method: string, path: string, body: unknown) =>
        dispatch(runtime, {
          method,
          path,
          headers: {
            cookie: world.owner.sessionCookie,
            "x-school-id": world.schoolA.publicId,
          },
          body,
        });
      const refused = {
        status: 400,
        body: { details: { reason: "scorm_package_required" } },
      };
      const lessons = `/v1/products/${world.noteA.publicId}/lessons`;
      const scorm = { title: "Package", type: "scorm" };
      expect(
        await send("POST", lessons, { ...scorm, status: "published" }),
      ).toMatchObject(refused);
      const created = await send("POST", lessons, scorm);
      expect(created.status).toBe(201);
      const lesson = `/v1/lessons/${(created.body as { id: string }).id}`;
      expect(await send("PATCH", lesson, { status: "published" })).toMatchObject(
        refused,
      );

      const mediaId = await addPackage(runtime, world);
      // Attached but not processed; the refused call attaches nothing.
      expect(
        await send("PATCH", lesson, { status: "published", mediaId }),
      ).toMatchObject(refused);
      expect(await runtime.db.select().from(schema.mediaReferences)).toHaveLength(0);

      const attached = await send("PATCH", lesson, {
        mediaId,
        content: { mediaId, launchUrl: "index.html" },
        expectedContentVersion: 1,
      });
      expect(attached.status).toBe(200);
      expect(await send("PATCH", lesson, { status: "published" })).toMatchObject({
        status: 200,
        body: { status: "published", mediaId },
      });
    } finally {
      await runtime.close();
    }
  });

  it("ports manifest-derived launch metadata from the production extractor", () => {
    const manifest = `<?xml version="1.0"?>
      <manifest xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_v1p3" identifier="course">
        <organizations default="org-1">
          <organization identifier="org-1"><title>Onboarding</title>
            <item identifier="item-1" identifierref="resource-1"><title>Launch</title></item>
          </organization>
        </organizations>
        <resources>
          <resource identifier="resource-1" adlcp:scormType="sco" href="content/start.html" />
        </resources>
      </manifest>`;
    const packageInfo = parseScormManifest(
      zipSync({
        "imsmanifest.xml": new TextEncoder().encode(manifest),
        "content/": new Uint8Array(),
        "content/start.html": new TextEncoder().encode("<h1>Start</h1>"),
      }),
    );
    expect(packageInfo).toEqual({
      version: "2004",
      title: "Onboarding",
      entryPoint: "content/start.html",
      scoCount: 1,
      fileCount: 2,
      objectives: [],
    });
  });

  it("keeps the launch file's query string and fragment", () => {
    const entryPoint = (href: string) =>
      parseScormManifest(
        zipSync({
          "imsmanifest.xml": new TextEncoder().encode(
            `<manifest><resources><resource identifier="r" href="${href}" /></resources></manifest>`,
          ),
          "shared/start.html": new Uint8Array(),
        }),
      ).entryPoint;
    expect(entryPoint("shared/start.html?content=intro&amp;page=2")).toBe(
      "shared/start.html?content=intro&page=2",
    );
    expect(entryPoint("shared/start.html#/intro")).toBe("shared/start.html#/intro");
    expect(entryPoint("shared/start.html?next=../a.html")).toBe(
      "shared/start.html?next=../a.html",
    );
    expect(() => entryPoint("../start.html?content=intro")).toThrow(
      "scorm_entry_point_missing",
    );
    expect(() => entryPoint("?content=intro")).toThrow("scorm_entry_point_missing");
  });

  it("counts a package's activities and reads the first one's objectives", () => {
    const item = (name: string) => `
      <item identifier="${name}" identifierref="r-${name}"><title>${name}</title>
        <imsss:sequencing><imsss:objectives>
          <imsss:primaryObjective objectiveID="${name}-main" satisfiedByMeasure="true">
            <imsss:minNormalizedMeasure>0.8</imsss:minNormalizedMeasure>
          </imsss:primaryObjective>
          <imsss:objective objectiveID="${name}-extra"></imsss:objective>
        </imsss:objectives></imsss:sequencing>
      </item>`;
    const packageInfo = parseScormManifest(
      zipSync({
        "imsmanifest.xml": new TextEncoder().encode(`<?xml version="1.0"?>
          <manifest xmlns:imsss="http://www.imsglobal.org/xsd/imsss" identifier="course">
            <organizations><organization identifier="org"><title>Golf</title>
              ${item("rules")}${item("scoring")}
            </organization></organizations>
            <resources>
              <resource identifier="r-rules" adlcp:scormType="sco" href="rules.html" />
              <resource identifier="r-scoring" adlcp:scormType="sco" href="scoring.html" />
            </resources>
          </manifest>`),
        "rules.html": new Uint8Array(),
        "scoring.html": new Uint8Array(),
      }),
    );
    expect(packageInfo).toMatchObject({
      entryPoint: "rules.html",
      scoCount: 2,
      objectives: ["rules-main", "rules-extra"],
    });
  });

  it("counts a lesson as finished only when the package says so", () => {
    const done = (cmi: unknown) => scormReportsCompletion({ cmi });
    for (const lesson_status of ["completed", "passed"]) {
      expect(done({ core: { lesson_status } })).toBe(true);
    }
    for (const lesson_status of ["incomplete", "failed", "browsed", "not attempted"]) {
      expect(
        done({
          suspend_data: "page=3",
          core: { lesson_status, session_time: "00:01:00", exit: "suspend" },
        }),
      ).toBe(false);
    }
    expect(done({ completion_status: "completed" })).toBe(true);
    expect(done({ completion_status: "completed", success_status: "unknown" })).toBe(true);
    expect(done({ completion_status: "incomplete", success_status: "passed" })).toBe(true);
    expect(done({ completion_status: "completed", success_status: "failed" })).toBe(false);
    expect(done({ completion_status: "incomplete", suspend_data: "page=3" })).toBe(false);
    expect(scormReportsCompletion(undefined)).toBe(false);
    expect(scormReportsCompletion({ cmi: null })).toBe(false);
  });

  it("returns the missing entry-point detail used by the production validator", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const manifest = `<?xml version="1.0"?>
      <manifest xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_v1p3" identifier="course">
        <organizations default="org-1">
          <organization identifier="org-1"><title>Broken package</title>
            <item identifier="item-1" identifierref="resource-1"><title>Launch</title></item>
          </organization>
        </organizations>
        <resources>
          <resource identifier="resource-1" adlcp:scormType="sco" href="shared/launchpage.html?content=playing" />
        </resources>
      </manifest>`;
    const packageBytes = zipSync({
      "imsmanifest.xml": new TextEncoder().encode(manifest),
      "shared/other.html": new TextEncoder().encode("<h1>Other</h1>"),
    });
    const memoryMediaLit = new MemoryMediaLitClient(() => clock.now());
    const mediaLit: MediaLitClient = {
      authorizeUpload: (input) => memoryMediaLit.authorizeUpload(input),
      finalizeUpload: (input) => memoryMediaLit.finalizeUpload(input),
      inspectUpload: (input) => memoryMediaLit.inspectUpload(input),
      readUploadHead: (input) => memoryMediaLit.readUploadHead(input),
      discardUpload: (input) => memoryMediaLit.discardUpload(input),
      getAsset: async (input) => ({
        ...(await memoryMediaLit.getAsset(input)),
        canonicalUrl: `data:application/zip;base64,${Buffer.from(packageBytes).toString("base64")}`,
      }),
      deleteAsset: (input) => memoryMediaLit.deleteAsset(input),
    };
    const runtime = await createPgliteRuntime({ clock, mediaLit, billingMode: "oss" });
    try {
      const world = await seedWorld(runtime, clock);
      const headers = {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      };
      const authorization = await dispatch(runtime, {
        method: "POST",
        path: "/v1/media/upload-authorizations",
        headers,
        body: {
          fileName: "broken-scorm.zip",
          mimeType: "application/zip",
          byteSize: packageBytes.byteLength,
          purpose: "lesson_media",
          accessPolicy: "private",
        },
      });
      expect(authorization.status).toBe(201);
      const finalized = await dispatch(runtime, {
        method: "POST",
        path: "/v1/media",
        headers,
        body: {
          ...uploadIds(authorization.body),
          accessPolicy: "private",
        },
      });
      expect(finalized.status).toBe(201);
      const mediaId = (finalized.body as { id: string }).id;
      const lesson = await dispatch(runtime, {
        method: "POST",
        path: `/v1/products/${world.noteA.publicId}/lessons`,
        headers,
        body: {
          title: "Broken SCORM",
          type: "scorm",
          content: {},
          mediaId,
        },
      });
      expect(lesson.status).toBe(201);
      const processed = await dispatch(runtime, {
        method: "POST",
        path: `/v1/lessons/${(lesson.body as { id: string }).id}/scorm/process`,
        headers,
        body: { mediaId },
      });
      expect(processed).toMatchObject({
        status: 400,
        body: {
          code: "validation_failed",
          details: {
            reason: "scorm_entry_point_not_found",
            entryPoint: "shared/launchpage.html",
          },
        },
      });
    } finally {
      await runtime.close();
    }
  });

  it("makes the processed package the lesson's own file, replacing an earlier one", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const packageBytes = zipSync({
      "imsmanifest.xml": new TextEncoder().encode(`<?xml version="1.0"?>
        <manifest identifier="course">
          <organizations default="org-1">
            <organization identifier="org-1"><title>Safety</title>
              <item identifier="item-1" identifierref="resource-1"><title>Start</title></item>
            </organization>
          </organizations>
          <resources><resource identifier="resource-1" href="start.html" /></resources>
        </manifest>`),
      "start.html": new TextEncoder().encode("<h1>Start</h1>"),
    });
    const mediaLit = Object.assign(new MemoryMediaLitClient(() => clock.now()), {
      getAsset: async () => ({
        canonicalUrl: `data:application/zip;base64,${Buffer.from(packageBytes).toString("base64")}`,
        byteSize: packageBytes.byteLength,
      }),
    }) as unknown as MediaLitClient;
    const runtime = await createPgliteRuntime({ clock, mediaLit, billingMode: "oss" });
    try {
      const world = await seedWorld(runtime, clock);
      const send = (method: string, path: string, body?: unknown) =>
        dispatch(runtime, {
          method,
          path,
          headers: {
            cookie: world.owner.sessionCookie,
            "x-school-id": world.schoolA.publicId,
          },
          body,
        });
      const created = await send(
        "POST",
        `/v1/products/${world.noteA.publicId}/lessons`,
        { title: "Package", type: "scorm" },
      );
      const lesson = `/v1/lessons/${(created.body as { id: string }).id}`;
      for (let round = 0; round < 2; round += 1) {
        const mediaId = await addPackage(runtime, world);
        expect(
          await send("POST", `${lesson}/scorm/process`, { mediaId }),
        ).toMatchObject({
          status: 200,
          body: { success: true },
        });
        expect(await send("GET", lesson)).toMatchObject({
          status: 200,
          body: { mediaId, content: { mediaId, launchUrl: "start.html" } },
        });
        expect(await runtime.db.select().from(schema.mediaReferences)).toHaveLength(1);
      }
      expect((await send("PATCH", lesson, { status: "published" })).status).toBe(200);
    } finally {
      await runtime.close();
    }
  });

  it("persists production-compatible runtime state per learner enrollment", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    // OSS mode: SCORM is on every plan there (cloud gating has its own tests).
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    const world = await seedWorld(runtime, clock);

    const product = await dispatch(runtime, {
      method: "POST",
      path: "/v1/products",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: { kind: "course", title: "SCORM course" },
    });
    const productId = (product.body as { id: string }).id;
    await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${productId}/plans`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: { name: "Free access", kind: "free", amountMinor: 0 },
    });
    const removePlaceholder = await ensureLiveLesson(runtime, productId);
    await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${productId}`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: { status: "published" },
    });
    await removePlaceholder();
    const mediaId = await addPackage(runtime, world);
    const lesson = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${productId}/lessons`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: {
        title: "SCORM lesson",
        type: "scorm",
        mediaId,
        content: { mediaId, launchUrl: "index.html" },
      },
    });
    const lessonId = (lesson.body as { id: string }).id;
    await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/lessons/${lessonId}`,
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: { status: "published" },
    });

    const signedUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: {},
      body: {
        schoolId: world.schoolA.publicId,
        email: "scorm-learner@example.com",
        password: "learner-password-1",
        name: "SCORM Learner",
      },
    });
    expect(signedUp.status).toBe(201);
    const learnerCookie = cookieFrom(signedUp.headers);
    expect(learnerCookie.startsWith(`${LEARNER_SESSION_COOKIE}=`)).toBe(true);

    const beforeEnrollment = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/products/${productId}/lessons/${lessonId}/scorm/runtime`,
      headers: {
        cookie: learnerCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(beforeEnrollment.status).toBe(403);
    // The storefront checks access for every file of a package this way. The
    // media service doesn't know this package, so asking it would fail.
    const packageMedia = (query: string) =>
      dispatch(runtime, {
        method: "GET",
        path: `/v1/public/${world.schoolA.publicId}/products/${productId}/lessons/${lessonId}/media${query}`,
        headers: { cookie: learnerCookie },
      });
    expect((await packageMedia("?stored=true")).status).toBe(403);

    const enrolled = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/memberships",
      headers: {
        cookie: learnerCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: { productId },
    });
    expect(enrolled.status).toBe(201);
    expect(await packageMedia("?stored=true")).toMatchObject({
      status: 200,
      body: { id: mediaId, lessonType: "scorm" },
    });
    expect((await packageMedia("")).status).toBe(500);

    const initial = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/products/${productId}/lessons/${lessonId}/scorm/runtime`,
      headers: {
        cookie: learnerCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(initial).toMatchObject({ status: 200, body: { cmi: {} } });

    const completionBeforeRuntime = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/lessons/${lessonId}/complete`,
      headers: {
        cookie: learnerCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: {},
    });
    expect(completionBeforeRuntime).toMatchObject({
      status: 400,
      body: { details: { reason: "scorm_content_incomplete" } },
    });

    const updated = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/products/${productId}/lessons/${lessonId}/scorm/runtime`,
      headers: {
        cookie: learnerCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: {
        updates: {
          "cmi.core.lesson_status": "incomplete",
          "cmi.suspend_data": "chapter-1",
        },
      },
    });
    expect(updated).toMatchObject({
      status: 200,
      body: {
        cmi: { core: { lesson_status: "incomplete" }, suspend_data: "chapter-1" },
      },
    });

    // Saves sent together take turns, so none drops what another one saved.
    // The test database never runs two at once, so this checks the lock.
    const queries: string[] = [];
    const db = drizzle(runtime.client as PGlite, {
      schema,
      logger: { logQuery: (query) => queries.push(query) },
    }) as unknown as AppDb;
    await dispatch({ ...runtime, db }, {
      method: "POST",
      path: `/v1/learner/products/${productId}/lessons/${lessonId}/scorm/runtime`,
      headers: { cookie: learnerCookie, "x-school-id": world.schoolA.publicId },
      body: { element: "cmi.core.lesson_location", value: "2" },
    });
    const locked = queries.findIndex((query) =>
      /from "learner_memberships" .* for no key update$/.test(query),
    );
    const read = queries.findIndex((query) => /from "scorm_runtime_states"/.test(query));
    expect(locked).toBeGreaterThan(-1);
    expect(read).toBeGreaterThan(locked);

    const complete = () =>
      dispatch(runtime, {
        method: "POST",
        path: `/v1/learner/lessons/${lessonId}/complete`,
        headers: { cookie: learnerCookie, "x-school-id": world.schoolA.publicId },
        body: {},
      });
    // Saved progress isn't enough while the package says "incomplete".
    expect(await complete()).toMatchObject({
      status: 400,
      body: { details: { reason: "scorm_content_incomplete" } },
    });
    expect(await runtime.db.select().from(schema.lessonProgress)).toHaveLength(0);

    const compatibilityUpdate = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/products/${productId}/lessons/${lessonId}/scorm/runtime`,
      headers: {
        cookie: learnerCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: { element: "cmi.core.lesson_status", value: "completed" },
    });
    expect(compatibilityUpdate.status).toBe(200);

    const completed = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/lessons/${lessonId}/complete`,
      headers: {
        cookie: learnerCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: {},
    });
    expect(completed.status).toBe(200);

    // Reopening the package and failing its test doesn't undo the completion.
    const setStatus = (value: string) =>
      dispatch(runtime, {
        method: "POST",
        path: `/v1/learner/products/${productId}/lessons/${lessonId}/scorm/runtime`,
        headers: { cookie: learnerCookie, "x-school-id": world.schoolA.publicId },
        body: { element: "cmi.core.lesson_status", value },
      });
    await setStatus("failed");
    expect(await complete()).toMatchObject({
      status: 200,
      body: { completedAt: (completed.body as { completedAt: string }).completedAt },
    });
    await setStatus("completed");

    const persisted = await dispatch(runtime, {
      method: "GET",
      path: `/v1/learner/products/${productId}/lessons/${lessonId}/scorm/runtime`,
      headers: {
        cookie: learnerCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(persisted).toMatchObject({
      status: 200,
      body: {
        cmi: { core: { lesson_status: "completed" }, suspend_data: "chapter-1" },
      },
    });

    const unsafe = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/products/${productId}/lessons/${lessonId}/scorm/runtime`,
      headers: {
        cookie: learnerCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: { element: "cmi.__proto__.polluted", value: "yes" },
    });
    expect(unsafe.status).toBe(400);

    for (const [length, status] of [
      [64_001, 400],
      [64_000, 200],
    ] as const) {
      const resumeData = await dispatch(runtime, {
        method: "POST",
        path: `/v1/learner/products/${productId}/lessons/${lessonId}/scorm/runtime`,
        headers: {
          cookie: learnerCookie,
          "x-school-id": world.schoolA.publicId,
        },
        body: { updates: { "cmi.suspend_data": "x".repeat(length) } },
      });
      expect(resumeData.status).toBe(status);
    }

    const states = await runtime.db
      .select()
      .from(schema.scormRuntimeStates)
      .where(
        eq(
          schema.scormRuntimeStates.lessonId,
          (
            await runtime.db
              .select({ id: schema.lessons.id })
              .from(schema.lessons)
              .where(eq(schema.lessons.publicId, lessonId))
              .limit(1)
          )[0]!.id,
        ),
      );
    expect(states).toHaveLength(1);
    expect(states[0]?.state).toMatchObject({
      cmi: { suspend_data: "x".repeat(64_000) },
    });
    await runtime.close();
  });
});
