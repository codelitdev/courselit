import { describe, expect, it } from "bun:test";
import type { Clock } from "@codelitdev/platform";
import { contract } from "@courselit/api-contract";
import { createPgliteRuntime } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

const MEETING = "https://zoom.us/j/1234567890";
const MARKDOWN = `Bring one question.\n\n<LiveSession startsAt="2026-03-10T15:00:00Z" duration={90} url="${MEETING}" />`;

type LearnerProduct = { lessons: Array<{ id: string; content: unknown }> };

function settableClock(start: string): Clock & { set(at: string): void } {
  let at = new Date(start);
  return {
    now: () => new Date(at),
    set(value: string) {
      at = new Date(value);
    },
  };
}

async function setup() {
  const clock = settableClock("2026-03-01T00:00:00.000Z");
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const adminHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const admin = (method: string, path: string, body?: unknown) =>
    dispatch(runtime, { method, path, headers: adminHeaders, body });
  const product = await admin("POST", "/v1/products", {
    kind: "course",
    title: "Live course",
  });
  const productId = (product.body as { id: string }).id;
  await admin("POST", `/v1/products/${productId}/plans`, {
    name: "Free access",
    kind: "free",
    amountMinor: 0,
  });
  const removePlaceholder = await ensureLiveLesson(runtime, productId);
  await admin("PATCH", `/v1/products/${productId}`, { status: "published" });
  await removePlaceholder();
  return { runtime, world, admin, productId, clock };
}

const sessionOf = (body: unknown, lessonId: string) => {
  const lesson = (body as LearnerProduct).lessons.find((item) => item.id === lessonId);
  const content = lesson?.content as {
    content?: Array<{ type: string; attrs?: unknown }>;
  };
  return content?.content?.find((node) => node.type === "liveSession")?.attrs;
};

describe("live session block", () => {
  it("saves from Markdown and shows the meeting link only to enrolled learners and previews", async () => {
    const { runtime, world, admin, productId } = await setup();
    try {
      const created = await admin("POST", `/v1/products/${productId}/lessons`, {
        title: "Day 1 discussion",
        markdown: MARKDOWN,
        status: "published",
        requiresEnrollment: false,
      });
      expect(created.status).toBe(201);
      const lessonId = (created.body as { id: string }).id;
      expect((created.body as { markdown: string }).markdown).toContain(
        `<LiveSession startsAt="2026-03-10T15:00:00.000Z" duration={90} url="${MEETING}" />`,
      );

      // A visitor reads the free preview: the time, never the link.
      const anonymous = await dispatch(runtime, {
        method: "GET",
        path: `/v1/public/${world.schoolA.publicId}/products/${productId}`,
        headers: {},
      });
      expect(anonymous.status).toBe(200);
      expect(sessionOf(anonymous.body, lessonId)).toEqual({
        startsAt: "2026-03-10T15:00:00.000Z",
        duration: 90,
        url: null,
      });
      expect(JSON.stringify(anonymous.body)).not.toContain("zoom.us");
      contract.getPublicProduct.responses[200].parse(anonymous.body);

      // An enrolled learner gets the link.
      const signedUp = await dispatch(runtime, {
        method: "POST",
        path: "/v1/learner/auth/sign-up",
        headers: { "x-school-id": world.schoolA.publicId },
        body: {
          schoolId: world.schoolA.publicId,
          email: "live-learner@example.com",
          password: "learner-password-1",
          name: "Live Learner",
        },
      });
      expect(signedUp.status).toBe(201);
      const learnerHeaders = {
        cookie: signedUp.headers?.["Set-Cookie"] as string,
        "x-school-id": world.schoolA.publicId,
      };
      const readAsLearner = () =>
        dispatch(runtime, {
          method: "GET",
          path: `/v1/public/${world.schoolA.publicId}/products/${productId}`,
          headers: learnerHeaders,
        });
      expect(sessionOf((await readAsLearner()).body, lessonId)).toMatchObject({
        url: null,
      });
      const enrolled = await dispatch(runtime, {
        method: "POST",
        path: "/v1/learner/memberships",
        headers: learnerHeaders,
        body: { productId },
      });
      expect(enrolled.status).toBe(201);
      expect(sessionOf((await readAsLearner()).body, lessonId)).toMatchObject({
        url: MEETING,
      });

      // The author's preview shows it too.
      const grant = await admin("POST", `/v1/products/${productId}/preview`, {
        ttlSeconds: 300,
      });
      const preview = await dispatch(runtime, {
        method: "GET",
        path: `/v1/preview/products/${productId}`,
        headers: { "x-preview-token": (grant.body as { token: string }).token },
      });
      expect(sessionOf(preview.body, lessonId)).toMatchObject({ url: MEETING });
    } finally {
      await runtime.close();
    }
  });

  it("can't be completed before the last session starts", async () => {
    const { runtime, world, admin, productId, clock } = await setup();
    try {
      const created = await admin("POST", `/v1/products/${productId}/lessons`, {
        title: "Two calls",
        markdown: `${MARKDOWN}\n\n<LiveSession startsAt="2026-03-10T18:00:00Z" url="${MEETING}" />`,
        status: "published",
      });
      expect(created.status).toBe(201);
      const lessonId = (created.body as { id: string }).id;
      clock.set("2026-03-10T14:00:00.000Z");
      const signedUp = await dispatch(runtime, {
        method: "POST",
        path: "/v1/learner/auth/sign-up",
        headers: { "x-school-id": world.schoolA.publicId },
        body: {
          schoolId: world.schoolA.publicId,
          email: "live-completer@example.com",
          password: "learner-password-1",
          name: "Live Completer",
        },
      });
      const learnerHeaders = {
        cookie: signedUp.headers?.["Set-Cookie"] as string,
        "x-school-id": world.schoolA.publicId,
      };
      await dispatch(runtime, {
        method: "POST",
        path: "/v1/learner/memberships",
        headers: learnerHeaders,
        body: { productId },
      });
      const complete = () =>
        dispatch(runtime, {
          method: "POST",
          path: `/v1/learner/lessons/${lessonId}/complete`,
          headers: learnerHeaders,
          body: {},
        });

      expect(await complete()).toMatchObject({
        status: 400,
        body: {
          details: {
            reason: "live_session_not_started",
            startsAt: "2026-03-10T18:00:00.000Z",
          },
        },
      });
      // After the first call, still before the second.
      clock.set("2026-03-10T16:00:00.000Z");
      expect((await complete()).status).toBe(400);
      clock.set("2026-03-10T18:00:00.000Z");
      expect((await complete()).status).toBe(200);
    } finally {
      await runtime.close();
    }
  });

  it("refuses an http link or a time without a zone", async () => {
    const { runtime, admin, productId } = await setup();
    try {
      for (const markdown of [
        '<LiveSession startsAt="2026-03-10T15:00:00Z" url="http://zoom.us/j/1" />',
        '<LiveSession startsAt="2026-03-10T15:00:00" url="https://zoom.us/j/1" />',
      ]) {
        const created = await admin("POST", `/v1/products/${productId}/lessons`, {
          title: "Session",
          markdown,
        });
        expect(created.status).toBe(400);
      }
    } finally {
      await runtime.close();
    }
  });
});
