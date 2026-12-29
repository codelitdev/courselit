import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { MemoryMediaLitClient } from "./media.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { signInLearner } from "./test-learner-auth.js";
import { dispatch } from "./dispatch.js";
import { uploadIds } from "./test-media.js";

const bytes = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));

class RecordingClient extends MemoryMediaLitClient {
  discarded: string[] = [];
  override async discardUpload(input: { schoolId: string; uploadId: string }) {
    this.discarded.push(input.uploadId);
    await super.discardUpload(input);
  }
}

async function setup() {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const mediaLit = new RecordingClient(() => clock.now());
  const runtime = await createPgliteRuntime({ clock, mediaLit });
  const world = await seedWorld(runtime, clock);
  const staff = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };
  const signedIn = await signInLearner(
    runtime.db,
    { email: "uploads@example.com", schoolPublicId: world.schoolA.publicId },
    clock,
    "req_test",
  );
  if (!signedIn.ok) throw new Error("sign-in failed");
  const learner = {
    cookie: `courselit.learner.session=${signedIn.token}`,
    "x-school-id": world.schoolA.publicId,
  };
  const post = (path: string, headers: Record<string, string>, body: unknown) =>
    dispatch(runtime, { method: "POST", path, headers, body });
  const authorize = (file: Record<string, unknown>) =>
    post("/v1/media/upload-authorizations", staff, {
      fileName: "file",
      byteSize: 1024,
      accessPolicy: "public",
      purpose: "product_artwork",
      mimeType: "image/png",
      ...file,
    });
  const save = (authorized: { body?: unknown }, change: Record<string, unknown> = {}) =>
    post("/v1/media", staff, { ...uploadIds(authorized.body), ...change });
  const savedRows = () => runtime.db.select().from(schema.media);
  return { runtime, world, mediaLit, staff, learner, post, authorize, save, savedRows };
}

const refusal = (response: { status: number; body?: unknown }) => [
  response.status,
  (response.body as { details?: { reason?: string } }).details?.reason,
];

describe.serial("what an upload may be", () => {
  it("refuses a page as artwork when it is authorized", async () => {
    const t = await setup();
    try {
      for (const mimeType of ["text/html", "image/svg+xml", "application/xhtml+xml"]) {
        expect(refusal(await t.authorize({ mimeType }))).toEqual([
          400,
          "unsupported_media_type",
        ]);
      }
      expect(
        refusal(await t.authorize({ mimeType: "text/html", purpose: "downloadable_file" })),
      ).toEqual([400, "unsupported_media_type"]);
    } finally {
      await t.runtime.close();
    }
  });

  it("refuses and discards a file that isn't what was authorized", async () => {
    const t = await setup();
    try {
      for (const [change, content, reason] of [
        [{ mimeType: "text/html" }, null, "unsupported_media_type"],
        [{ accessPolicy: "private" }, null, "media_access_mismatch"],
        [{}, "just text", "media_content_mismatch"],
        [{}, "<html><body>Sign in</body></html>", "media_content_mismatch"],
      ] as const) {
        const authorized = await t.authorize({});
        expect(authorized.status).toBe(201);
        const { uploadId } = uploadIds(authorized.body);
        t.mediaLit.changeUpload(uploadId, change);
        if (content !== null) t.mediaLit.setUploadBytes(uploadId, bytes(content));
        expect(refusal(await t.save(authorized))).toEqual([400, reason]);
        expect(t.mediaLit.discarded.at(-1)).toBe(uploadId);
        expect(refusal(await t.save(authorized))).toEqual([400, "upload_not_ready"]);
      }
      const logo = await t.authorize({ purpose: "school_branding" });
      t.mediaLit.changeUpload(uploadIds(logo.body).uploadId, { byteSize: 3 * 1024 * 1024 });
      expect(refusal(await t.save(logo))).toEqual([400, "file_too_large"]);
      expect(await t.savedRows()).toEqual([]);
      expect(t.mediaLit.assetCount()).toBe(0);
    } finally {
      await t.runtime.close();
    }
  });

  it("keeps the purpose and access approved first", async () => {
    const t = await setup();
    try {
      const authorized = await t.authorize({
        purpose: "downloadable_file",
        accessPolicy: "private",
        mimeType: "text/html",
      });
      expect(refusal(await t.save(authorized, { accessPolicy: "public" }))).toEqual([
        400,
        "media_access_mismatch",
      ]);
      const token = uploadIds(authorized.body).authorizationToken;
      expect(
        refusal(
          await t.save(authorized, {
            authorizationToken: token.replace("private", "public"),
          }),
        ),
      ).toEqual([400, "invalid_upload_authorization"]);
      expect((await t.save(authorized, { authorizationToken: undefined })).status).toBe(400);

      const saved = await t.save(authorized);
      expect(saved.status).toBe(201);
      expect(saved.body).toMatchObject({ accessPolicy: "private" });
      // Nor can it be made public afterwards.
      const published = await dispatch(t.runtime, {
        method: "PATCH",
        path: `/v1/media/${(saved.body as { id: string }).id}`,
        headers: t.staff,
        body: { accessPolicy: "public" },
      });
      expect(refusal(published)).toEqual([400, "unsupported_public_type"]);
    } finally {
      await t.runtime.close();
    }
  });

  it("still saves the files each purpose is for", async () => {
    const t = await setup();
    try {
      for (const [purpose, mimeType, accessPolicy] of [
        ["product_artwork", "image/png", "public"],
        ["blog_artwork", "image/jpeg", "public"],
        ["community_artwork", "image/webp", "public"],
        ["school_branding", "image/svg+xml", "public"],
        ["website_page", "image/gif", "public"],
        ["certificate_template", "image/png", "public"],
        ["email_content", "image/png", "public"],
        ["learner_avatar", "image/webp", "public"],
        ["community_content", "image/png", "public"],
        ["product_content", "image/png", "public"],
        ["product_content", "application/zip", "private"],
        ["lesson_content", "image/jpeg", "public"],
        ["lesson_media", "video/mp4", "private"],
        ["lesson_media", "application/pdf", "private"],
        ["lesson_media", "application/zip", "private"],
        ["downloadable_file", "text/csv", "private"],
      ] as const) {
        const authorized = await t.authorize({ purpose, mimeType, accessPolicy });
        const saved = await t.save(authorized);
        expect([purpose, mimeType, saved.status]).toEqual([purpose, mimeType, 201]);
        expect(saved.body).toMatchObject({ mimeType, accessPolicy });
      }
    } finally {
      await t.runtime.close();
    }
  });

  it("keeps an upload whose bytes can't be read, so saving can be retried", async () => {
    const t = await setup();
    try {
      const authorized = await t.authorize({});
      const read = t.mediaLit.readUploadHead.bind(t.mediaLit);
      t.mediaLit.readUploadHead = async () => {
        throw new Error("timeout");
      };
      expect(refusal(await t.save(authorized))).toEqual([400, "upload_not_ready"]);
      expect(t.mediaLit.discarded).toEqual([]);
      t.mediaLit.readUploadHead = read;
      expect((await t.save(authorized)).status).toBe(201);
    } finally {
      await t.runtime.close();
    }
  });

  it("checks learners' profile photos and community files the same way", async () => {
    const t = await setup();
    try {
      const [account] = await t.runtime.db
        .select()
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.email, "uploads@example.com"));
      await t.runtime.db.insert(schema.learnerMemberships).values({
        id: crypto.randomUUID(),
        publicId: "mbr_uploads",
        schoolId: t.world.schoolA.id,
        schoolAccountId: account!.id,
        entityType: "community",
        entityId: "cmt_test",
        status: "active",
        role: "post",
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      for (const [path, unsupported, otherAccess] of [
        ["/v1/learner/profile-media", "unsupported_avatar_type", "private"],
        ["/v1/learner/community-media", "unsupported_community_media_type", "public"],
      ] as const) {
        const upload = async (
          change: Parameters<MemoryMediaLitClient["changeUpload"]>[1],
          content?: string,
        ) => {
          const authorized = await t.post(`${path}/upload-authorizations`, t.learner, {
            fileName: "photo.png",
            mimeType: "image/png",
            byteSize: 1024,
          });
          expect(authorized.status).toBe(201);
          const { uploadId } = authorized.body as { uploadId: string };
          t.mediaLit.changeUpload(uploadId, change);
          if (content) t.mediaLit.setUploadBytes(uploadId, bytes(content));
          return t.post(path, t.learner, { uploadId });
        };
        expect(refusal(await upload({ mimeType: "text/html" }))).toEqual([400, unsupported]);
        expect(refusal(await upload({ accessPolicy: otherAccess }))).toEqual([
          400,
          "media_access_mismatch",
        ]);
        expect(refusal(await upload({}, "just text"))).toEqual([
          400,
          "media_content_mismatch",
        ]);
        expect(t.mediaLit.discarded.length % 3).toBe(0);
        expect((await upload({})).status).toBe(201);
      }
    } finally {
      await t.runtime.close();
    }
  });
});
