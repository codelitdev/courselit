import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { isGooglePictureUrl } from "./account-images.js";
import { createAdminAuth } from "./auth/better-auth.js";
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

describe.serial("a contact's photo, set by staff", () => {
  it("is an image from the school's own library, at the library's address", async () => {
    const t = await setup();
    try {
      const school = t.world.schoolA;
      const learner = await t.learner("contact@example.com");
      const [account] = await t.runtime.db
        .select({ id: schema.schoolAccounts.publicId })
        .from(schema.schoolAccounts)
        .where(eq(schema.schoolAccounts.email, "contact@example.com"));
      const save = (body: unknown) =>
        dispatch(t.runtime, {
          method: "PATCH",
          path: `/v1/contacts/${account!.id}`,
          headers: { cookie: t.world.owner.sessionCookie, "x-school-id": school.publicId },
          body,
        });
      const addMedia = async (
        publicId: string,
        change: Partial<typeof schema.media.$inferInsert> = {},
      ) => {
        const now = t.clock.now();
        await t.runtime.db.insert(schema.media).values({
          id: crypto.randomUUID(),
          publicId,
          schoolId: school.id,
          mediaLitId: `ml_${publicId}`,
          canonicalUrl: `https://cdn.example/${publicId}.png`,
          fileName: "photo.png",
          mimeType: "image/png",
          byteSize: 10,
          kind: "image",
          accessPolicy: "public",
          createdBy: t.world.owner.id,
          createdAt: now,
          updatedAt: now,
          ...change,
        });
      };
      await addMedia("med_photo");
      await addMedia("med_private", { accessPolicy: "private" });
      await addMedia("med_svg", { mimeType: "image/svg+xml" });
      await addMedia("med_gone", { status: "deleting" });
      await addMedia("med_elsewhere", { schoolId: t.world.schoolB.id });

      const url = DISALLOWED[0];
      for (const avatar of [
        { url },
        { mediaId: "med_unknown", url },
        { mediaId: "med_private" },
        { mediaId: "med_svg" },
        { mediaId: "med_gone" },
        { mediaId: "med_elsewhere" },
      ]) {
        expect((await save({ avatar, bio: "Changed" })).status).toBe(400);
      }
      expect(await learner.stored()).toBeNull();

      const photo = { mediaId: "med_photo", url: "https://cdn.example/med_photo.png" };
      const saved = await save({ avatar: { mediaId: "med_photo", url, thumbnailUrl: url } });
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({ avatar: photo, bio: "" });
      expect(await learner.stored()).toEqual(photo);

      // Sending back what the API returned, or something else, keeps it.
      expect((await save({ avatar: { ...photo, url } })).status).toBe(200);
      expect((await save({ bio: "Hello" })).status).toBe(200);
      expect(await learner.stored()).toEqual(photo);
      expect((await save({ avatar: null })).body).toMatchObject({ avatar: null });
      expect(await learner.stored()).toBeNull();
    } finally {
      await t.runtime.close();
    }
  });
});

describe.serial("a CourseLit user's own picture", () => {
  it("is Google's, their upload or their school's, whatever they send", async () => {
    const t = await setup();
    try {
      const base = "http://127.0.0.1:4999";
      const { auth } = createAdminAuth({
        db: t.runtime.db,
        publicApiUrl: base,
        secret: "test-secret-that-is-at-least-thirty-two-characters",
      });
      const post = (path: string, body: unknown, cookie = "") =>
        auth.handler(
          new Request(`${base}/api/auth${path}`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: base, cookie },
            body: JSON.stringify(body),
          }),
        );
      const email = "new-staff@example.com";
      const signIn = async (extra: object) => {
        const otp = await auth.api.createVerificationOTP({
          body: { email, type: "sign-in" },
        });
        const response = await post("/sign-in/email-otp", { email, otp, ...extra });
        expect(response.status).toBe(200);
        return response.headers
          .getSetCookie()
          .map((cookie) => cookie.split(";")[0])
          .join("; ");
      };
      const stored = async () => {
        const [user] = await t.runtime.db
          .select()
          .from(schema.user)
          .where(eq(schema.user.email, email));
        return user!;
      };

      const cookie = await signIn({ name: "New", image: DISALLOWED[0] });
      expect(await stored()).toMatchObject({ name: "New", image: null });
      const update = (body: unknown) => post("/update-user", body, cookie);

      const addMedia = async (id: string, change: Partial<typeof schema.media.$inferInsert>) => {
        const now = t.clock.now();
        const canonicalUrl = `https://cdn.example/${id}.png`;
        await t.runtime.db.insert(schema.media).values({
          id: crypto.randomUUID(),
          publicId: `med_${id}`,
          schoolId: t.world.schoolB.id,
          mediaLitId: `ml_${id}`,
          canonicalUrl,
          fileName: "photo.png",
          mimeType: "image/png",
          byteSize: 10,
          kind: "image",
          accessPolicy: "public",
          createdBy: t.world.owner.id,
          createdAt: now,
          updatedAt: now,
          ...change,
        });
        return canonicalUrl;
      };
      const own = await addMedia("own", { createdBy: (await stored()).id });
      const library = await addMedia("library", { schoolId: t.world.schoolA.id });
      const elsewhere = await addMedia("elsewhere", {});

      for (const image of [...DISALLOWED, library, elsewhere]) {
        const refused = await update({ name: "Changed", image });
        expect(refused.status).toBe(400);
        expect(await refused.json()).toMatchObject({ code: "PICTURE_NOT_ALLOWED" });
      }
      expect(await stored()).toMatchObject({ name: "New", image: null });

      for (const image of [own, GOOGLE_PICTURE, null]) {
        expect((await update({ image })).status).toBe(200);
        expect((await stored()).image).toBe(image);
      }

      // On the team of the school whose library holds it.
      const { id: userId } = await stored();
      const account = await ensureSchoolAccount(t.runtime.db, {
        schoolId: t.world.schoolA.id,
        userId,
        email,
        displayName: "New",
        clock: t.clock,
      });
      // Being a learner there isn't enough.
      expect((await update({ image: library })).status).toBe(400);
      const now = t.clock.now();
      await t.runtime.db.insert(schema.memberships).values({
        id: crypto.randomUUID(),
        publicId: "mbr_new_staff",
        schoolId: t.world.schoolA.id,
        schoolAccountId: account.id,
        createdAt: now,
        updatedAt: now,
      });
      expect((await update({ image: library })).status).toBe(200);
      expect((await update({ image: elsewhere })).status).toBe(400);

      // An older picture doesn't block saving a new name.
      await t.runtime.db
        .update(schema.user)
        .set({ image: DISALLOWED[0] })
        .where(eq(schema.user.id, userId));
      expect((await update({ name: "Renamed", image: DISALLOWED[0] })).status).toBe(200);
      expect((await stored()).name).toBe("Renamed");
      expect((await post("/update-user", { image: own })).status).toBe(401);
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
        await t.runtime.db.insert(schema.user).values({
          id: `user_row${index}`,
          name: "Person",
          email: `user-${email}`,
          emailVerified: true,
          image: url,
          createdAt: now,
          updatedAt: now,
        });
        byUrl.set(url, email);
      }
      const clearedUserImages = async () => {
        const rows = await t.runtime.db.select().from(schema.user);
        return [...byUrl]
          .filter(([, email]) => !rows.find((row) => row.email === `user-${email}`)!.image)
          .map(([url]) => url);
      };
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
        $client: { exec(sql: string): Promise<Array<{ rows: { accounts?: number; users?: number }[] }>> };
      }).$client;
      const results = await client.exec(script);
      const counted = results.flatMap((result) => result.rows);
      expect(
        counted.reduce((total, row) => total + Number(row.accounts ?? 0), 0),
      ).toBe(cleared.length);
      expect(counted.reduce((total, row) => total + Number(row.users ?? 0), 0)).toBe(
        cleared.length,
      );
      expect(await clearedUrls()).toEqual([]);
      expect(await clearedUserImages()).toEqual([]);

      await client.exec(script.replace("ROLLBACK;", "COMMIT;").replace("ROLLBACK;", "COMMIT;"));
      expect(await clearedUrls()).toEqual(cleared);
      expect(await clearedUserImages()).toEqual(cleared);
      expect(await learner.stored()).toMatchObject({ mediaId: photo.id });
    } finally {
      await t.runtime.close();
    }
  });
});
