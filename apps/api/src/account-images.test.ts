import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { isGooglePictureUrl } from "./account-images.js";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { ensureSchoolAccount } from "./learners.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { signUpLearner } from "./test-learner-auth.js";

const GOOGLE_PICTURE = "https://lh3.googleusercontent.com/a/ACg8ocJ=s96-c";
const DISALLOWED = [
  "https://elsewhere.example/pixel.png",
  "http://127.0.0.1/pixel.png",
  "javascript:alert(1)",
  "data:image/png;base64,iVBORw0KGgo=",
];

async function setup() {
  const clock = freezeRuntimeClock(new Date("2026-04-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
  const world = await seedWorld(runtime, clock);
  const learner = async (email: string, schoolPublicId = world.schoolA.publicId) => {
    const signedUp = await signUpLearner(
      runtime.db,
      { email, password: "securepassword123", name: "Learner", schoolPublicId },
      clock,
      "req-signup",
    );
    if (!signedUp.ok) throw new Error("sign up failed");
    const headers = {
      cookie: `courselit.learner.session=${signedUp.token}`,
      "x-school-id": schoolPublicId,
    };
    const call = (method: string, path: string, body?: unknown) =>
      dispatch(runtime, { method, path, headers, body });
    const upload = async () => {
      const authorized = await call(
        "POST",
        "/v1/learner/profile-media/upload-authorizations",
        { fileName: "me.png", mimeType: "image/png", byteSize: 1024 },
      );
      const saved = await call("POST", "/v1/learner/profile-media", {
        uploadId: (authorized.body as { uploadId: string }).uploadId,
      });
      expect(saved.status).toBe(201);
      return saved.body as { id: string; canonicalUrl: string };
    };
    return {
      upload,
      save: (body: unknown) => call("PATCH", "/v1/learner/me", body),
      stored: async () => {
        const [account] = await runtime.db
          .select({ avatar: schema.schoolAccounts.avatar })
          .from(schema.schoolAccounts)
          .where(eq(schema.schoolAccounts.publicId, signedUp.value.id));
        return account!.avatar;
      },
    };
  };
  return { clock, runtime, world, learner };
}

describe.serial("a learner's photo", () => {
  it("is one they uploaded, and can be replaced and removed", async () => {
    const t = await setup();
    try {
      const learner = await t.learner("photo@example.com");
      for (let round = 0; round < 2; round += 1) {
        const photo = await learner.upload();
        const saved = await learner.save({ avatarMediaId: photo.id });
        expect(saved.status).toBe(200);
        expect(saved.body).toMatchObject({
          avatarMediaId: photo.id,
          image: photo.canonicalUrl,
        });
        expect(await learner.stored()).toEqual({
          mediaId: photo.id,
          url: photo.canonicalUrl,
        });
        // Saving it again, or something else, keeps it.
        expect((await learner.save({ avatarMediaId: photo.id })).status).toBe(200);
        expect((await learner.save({ bio: "Hello" })).body).toMatchObject({
          image: photo.canonicalUrl,
        });
      }
      const removed = await learner.save({ avatarMediaId: null });
      expect(removed.body).toMatchObject({ avatarMediaId: null, image: null });
      expect(await learner.stored()).toBeNull();
    } finally {
      await t.runtime.close();
    }
  });

  it("is never an address the client sends, which is ignored", async () => {
    const t = await setup();
    try {
      const learner = await t.learner("address@example.com");
      for (const image of DISALLOWED) {
        const saved = await learner.save({ image, bio: "Hello" });
        expect(saved.status).toBe(200);
        expect(saved.body).toMatchObject({ image: null, bio: "Hello" });
        expect(await learner.stored()).toBeNull();
      }
      const photo = await learner.upload();
      await learner.save({ avatarMediaId: photo.id, image: DISALLOWED[0] });
      expect(await learner.stored()).toEqual({
        mediaId: photo.id,
        url: photo.canonicalUrl,
      });
    } finally {
      await t.runtime.close();
    }
  });

  it("can't be another person's or school's file, or one that isn't a photo", async () => {
    const t = await setup();
    try {
      const learner = await t.learner("mine@example.com");
      const other = await (await t.learner("other@example.com")).upload();
      const elsewhere = await (
        await t.learner("mine@example.com", t.world.schoolB.publicId)
      ).upload();
      const own = await learner.upload();
      for (const change of [
        { accessPolicy: "private" as const },
        { accessPolicy: "public" as const, mimeType: "text/html" },
        { mimeType: "image/png", status: "deleting" as const },
      ]) {
        await t.runtime.db
          .update(schema.media)
          .set(change)
          .where(eq(schema.media.publicId, own.id));
        expect((await learner.save({ avatarMediaId: own.id })).status).toBe(404);
      }
      for (const id of [other.id, elsewhere.id, "med_unknown", ""]) {
        const refused = await learner.save({ avatarMediaId: id, bio: "Changed" });
        expect(refused.status).toBe(404);
      }
      expect(await learner.stored()).toBeNull();
      expect((await learner.save({})).body).toMatchObject({ bio: "" });
    } finally {
      await t.runtime.close();
    }
  });

  it("starts as their Google picture or their own upload, no other address", async () => {
    const t = await setup();
    try {
      const pictureFor = async (email: string, image: string, uploadedBy?: string) => {
        const userId = `user_${email}`;
        const now = t.clock.now();
        await t.runtime.db.insert(schema.user).values({
          id: userId,
          name: "Person",
          email,
          emailVerified: true,
          image,
          createdAt: now,
          updatedAt: now,
        });
        if (uploadedBy) {
          await t.runtime.db.insert(schema.media).values({
            id: crypto.randomUUID(),
            publicId: `med_${email}`,
            schoolId: t.world.schoolB.id,
            mediaLitId: `ml_${email}`,
            canonicalUrl: image,
            fileName: "me.png",
            mimeType: "image/png",
            byteSize: 10,
            kind: "image",
            accessPolicy: "public",
            createdBy: uploadedBy === "self" ? userId : t.world.owner.id,
            createdAt: now,
            updatedAt: now,
          });
        }
        const account = await ensureSchoolAccount(t.runtime.db, {
          schoolId: t.world.schoolA.id,
          userId,
          email,
          displayName: "Person",
          image,
          clock: t.clock,
        });
        return account.avatar;
      };
      expect(await pictureFor("google@example.com", GOOGLE_PICTURE)).toEqual({
        url: GOOGLE_PICTURE,
      });
      expect(
        await pictureFor("staff@example.com", "https://cdn.example/me", "self"),
      ).toEqual({ url: "https://cdn.example/me" });
      expect(
        await pictureFor("copy@example.com", "https://cdn.example/theirs", "someone"),
      ).toBeNull();
      for (const [index, image] of DISALLOWED.entries()) {
        expect(await pictureFor(`bad${index}@example.com`, image)).toBeNull();
      }
    } finally {
      await t.runtime.close();
    }
  });
});

describe("isGooglePictureUrl", () => {
  it("accepts only Google's picture host over https", () => {
    expect(isGooglePictureUrl(GOOGLE_PICTURE)).toBe(true);
    for (const url of [
      ...DISALLOWED,
      "http://lh3.googleusercontent.com/a/x",
      "https://lh3.googleusercontent.com.elsewhere.example/a/x",
      "https://script.googleusercontent.com/a/x",
      "https://lh3.googleusercontent.com@elsewhere.example/a/x",
      "https://me:pw@lh3.googleusercontent.com/a/x",
      "https://lh3.googleusercontent.com:8443/a/x",
      "not a url",
    ]) {
      expect(isGooglePictureUrl(url)).toBe(false);
    }
  });
});

describe.serial("clear-disallowed-avatars.sql", () => {
  it("clears only pictures from elsewhere, and nothing until it is committed", async () => {
    const t = await setup();
    try {
      const learner = await t.learner("kept@example.com");
      const photo = await learner.upload();
      await learner.save({ avatarMediaId: photo.id });
      // A v0 school's picture, on the host its moved files are served from.
      const now = t.clock.now();
      await t.runtime.db.insert(schema.media).values({
        id: crypto.randomUUID(),
        publicId: "med_v0",
        schoolId: t.world.schoolA.id,
        mediaLitId: "v0",
        mediaLitGroup: "old-school",
        canonicalUrl: "https://old-cdn.example/p/v0/main.png",
        fileName: "v0.png",
        mimeType: "image/png",
        byteSize: 10,
        kind: "image",
        accessPolicy: "public",
        createdAt: now,
        updatedAt: now,
      });
      const kept = [GOOGLE_PICTURE, "https://old-cdn.example/p/other/main.png"];
      const cleared = [
        ...DISALLOWED,
        "https://old-cdn.example@elsewhere.example/x.png",
        "http://lh3.googleusercontent.com/a/x",
      ];
      const byUrl = new Map<string, string>();
      for (const [index, url] of [...kept, ...cleared].entries()) {
        const email = `row${index}@example.com`;
        await t.learner(email);
        await t.runtime.db
          .update(schema.schoolAccounts)
          .set({ avatar: { url } })
          .where(eq(schema.schoolAccounts.email, email));
        byUrl.set(url, email);
      }
      const clearedUrls = async () => {
        const rows = await t.runtime.db
          .select({
            email: schema.schoolAccounts.email,
            avatar: schema.schoolAccounts.avatar,
          })
          .from(schema.schoolAccounts);
        return [...byUrl]
          .filter(([, email]) => !rows.find((row) => row.email === email)!.avatar)
          .map(([url]) => url);
      };
      const script = readFileSync(
        new URL("../scripts/clear-disallowed-avatars.sql", import.meta.url),
        "utf8",
      );
      const client = (t.runtime.db as unknown as {
        $client: { exec(sql: string): Promise<Array<{ rows: { accounts: number }[] }>> };
      }).$client;
      const results = await client.exec(script);
      const counted = results.flatMap((result) => result.rows);
      expect(
        counted.reduce((total, row) => total + Number(row.accounts ?? 0), 0),
      ).toBe(cleared.length);
      expect(await clearedUrls()).toEqual([]);

      await client.exec(script.replace("ROLLBACK;", "COMMIT;").replace("ROLLBACK;", "COMMIT;"));
      expect(await clearedUrls()).toEqual(cleared);
      expect(await learner.stored()).toMatchObject({ mediaId: photo.id });
    } finally {
      await t.runtime.close();
    }
  });
});
