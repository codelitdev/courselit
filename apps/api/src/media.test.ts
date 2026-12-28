import { describe, expect, it } from "bun:test";
import {
  LEARNER_AVATAR_MAX_BYTES,
  SCHOOL_BRANDING_IMAGE_MAX_BYTES,
} from "@courselit/api-contract";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { type MediaLitAsset, MemoryMediaLitClient } from "./media.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { uploadIds } from "./test-media.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

function cookieFrom(headers?: Record<string, string>) {
  const header = headers?.["Set-Cookie"];
  if (!header) throw new Error("missing_set_cookie");
  return header.split(";", 1)[0]!;
}

/** A sealed file as the media service describes it. */
function schoolAsset(mediaLitId: string, group: string | null): MediaLitAsset {
  return {
    mediaLitId,
    group,
    canonicalUrl: `https://cdn.example.com/${mediaLitId}`,
    thumbnailUrl: null,
    fileName: mediaLitId,
    mimeType: "image/png",
    byteSize: 10,
    width: null,
    height: null,
  };
}

describe.serial("media library", () => {
  it("says uploads are unavailable when the media service doesn't answer", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const mediaLit = new MemoryMediaLitClient();
    mediaLit.authorizeUpload = async () => {
      throw new Error("connection refused");
    };
    const runtime = await createPgliteRuntime({ clock, mediaLit });
    const world = await seedWorld(runtime, clock);
    const response = await dispatch(runtime, {
      method: "POST",
      path: "/v1/media/upload-authorizations",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: {
        fileName: "cover.png",
        mimeType: "image/png",
        byteSize: 2048,
        purpose: "product_artwork",
        accessPolicy: "public",
      },
    });
    expect(response.status).toBe(500);
    expect(response.body).toMatchObject({
      code: "internal_error",
      details: { reason: "uploads_unavailable" },
    });
    await runtime.close();
  });

  it("authorizes, finalizes, searches, updates, and reconciles media references", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const headers = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
      "x-request-id": "req_media",
    };

    const authorization = await dispatch(runtime, {
      method: "POST",
      path: "/v1/media/upload-authorizations",
      headers,
      body: {
        fileName: "cover.png",
        mimeType: "image/png",
        byteSize: 2048,
        purpose: "product_artwork",
        accessPolicy: "public",
      },
    });
    expect(authorization.status).toBe(201);
    const saved = uploadIds(authorization.body);
    expect(saved.uploadId).toStartWith("upload_");

    const finalized = await dispatch(runtime, {
      method: "POST",
      path: "/v1/media",
      headers,
      body: { ...saved, altText: "Course cover", accessPolicy: "public" },
    });
    expect(finalized.status).toBe(201);
    const media = finalized.body as {
      id: string;
      schoolId: string;
      usageCount: number;
      canonicalUrl: string;
    };
    const canonicalUrl = media.canonicalUrl;
    expect(media).toMatchObject({
      schoolId: world.schoolA.publicId,
      category: "library",
      usageCount: 0,
      canonicalUrl: expect.any(String),
    });
    expect(finalized.body).not.toHaveProperty("mediaLitId");

    const invalidLesson = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${world.noteA.publicId}/lessons`,
      headers,
      body: {
        title: "PDF with image",
        content: {
          type: "doc",
          content: [{ type: "pdf", attrs: { media: media.id } }],
        },
      },
    });
    expect(invalidLesson.status).toBe(400);
    expect(invalidLesson.body).toMatchObject({
      code: "validation_failed",
      details: { reason: "lesson_media_type_mismatch" },
    });

    const videoAuthorization = await dispatch(runtime, {
      method: "POST",
      path: "/v1/media/upload-authorizations",
      headers,
      body: {
        fileName: "course-video.mp4",
        mimeType: "video/mp4",
        byteSize: 4096,
        purpose: "lesson_media",
        accessPolicy: "private",
      },
    });
    expect(videoAuthorization.status).toBe(201);
    const videoFinalized = await dispatch(runtime, {
      method: "POST",
      path: "/v1/media",
      headers,
      body: {
        ...uploadIds(videoAuthorization.body),
        accessPolicy: "private",
      },
    });
    expect(videoFinalized.status).toBe(201);
    const videoMediaId = (videoFinalized.body as { id: string }).id;

    const lesson = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${world.noteA.publicId}/lessons`,
      headers,
      body: {
        title: "Course video",
        content: {
          type: "doc",
          content: [{ type: "video", attrs: { media: videoMediaId } }],
        },
      },
    });
    expect(lesson.status).toBe(201);
    expect(lesson.body).toMatchObject({ type: "page", mediaId: null });

    const invalidUpdate = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/lessons/${(lesson.body as { id: string }).id}`,
      headers,
      body: {
        content: {
          type: "doc",
          content: [{ type: "video", attrs: { media: media.id } }],
        },
        expectedContentVersion: 1,
      },
    });
    expect(invalidUpdate.status).toBe(400);
    expect(invalidUpdate.body).toMatchObject({
      code: "validation_failed",
      details: { reason: "lesson_media_type_mismatch" },
    });

    const videoUsage = async () =>
      (
        (
          await dispatch(runtime, {
            method: "GET",
            path: `/v1/media/${videoMediaId}`,
            headers,
          })
        ).body as { usageCount: number }
      ).usageCount;
    // The page's Video block references the video.
    expect(await videoUsage()).toBe(1);
    const detached = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/lessons/${(lesson.body as { id: string }).id}`,
      headers,
      body: { content: { type: "doc", content: [] }, expectedContentVersion: 1 },
    });
    expect(detached.status).toBe(200);
    // The draft drops it, but learners' published page still uses it.
    expect(await videoUsage()).toBe(1);
    const published = await dispatch(runtime, {
      method: "POST",
      path: `/v1/lessons/${(lesson.body as { id: string }).id}/publish-content`,
      headers,
      body: {},
    });
    expect(published.status).toBe(200);
    expect(await videoUsage()).toBe(0);

    const listed = await dispatch(runtime, {
      method: "GET",
      path: "/v1/media?search=cover&limit=1",
      headers,
    });
    expect(listed.status).toBe(200);
    expect(listed.body).toMatchObject({ items: [{ id: media.id, usageCount: 0 }] });

    // Pickers for public places list only public files.
    const listIds = async (query: string) => {
      const response = await dispatch(runtime, {
        method: "GET",
        path: `/v1/media?${query}`,
        headers,
      });
      expect(response.status).toBe(200);
      return (response.body as { items: { id: string }[] }).items.map((item) => item.id);
    };
    expect(await listIds("accessPolicy=public")).toEqual([media.id]);
    expect(await listIds("accessPolicy=private")).toEqual([videoMediaId]);
    expect(new Set(await listIds(""))).toEqual(new Set([media.id, videoMediaId]));
    const badAccess = await dispatch(runtime, {
      method: "GET",
      path: "/v1/media?accessPolicy=secret",
      headers,
    });
    expect(badAccess.status).toBe(400);

    const featured = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${world.noteA.publicId}`,
      headers,
      body: {
        featuredImage: {
          mediaId: media.id,
          url: canonicalUrl,
          alt: "Course cover",
        },
      },
    });
    expect(featured.status).toBe(200);
    expect(featured.body).toMatchObject({
      featuredImage: {
        mediaId: media.id,
        url: canonicalUrl,
        alt: "Course cover",
      },
    });
    const productWithArtwork = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${world.noteA.publicId}`,
      headers,
    });
    expect(productWithArtwork.body).toMatchObject({
      featuredImage: { mediaId: media.id },
    });
    const removedArtwork = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${world.noteA.publicId}`,
      headers,
      body: { featuredImage: null },
    });
    expect(removedArtwork.status).toBe(200);
    expect(removedArtwork.body).toMatchObject({ featuredImage: null });

    const richDescription = JSON.stringify({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "image",
              attrs: {
                src: "https://cdn.example.com/course-cover-copy.png",
                mediaId: media.id,
                alt: "Course cover",
              },
            },
          ],
        },
      ],
    });
    const savedRichDescription = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${world.noteA.publicId}`,
      headers,
      body: { description: richDescription },
    });
    expect(savedRichDescription.status).toBe(200);
    const richTextReferences = await dispatch(runtime, {
      method: "GET",
      path: `/v1/media/${media.id}/references`,
      headers,
    });
    expect(richTextReferences.body).toMatchObject({
      items: [{ resourceType: "product_content", resourceId: world.noteA.publicId }],
    });

    const clearedRichDescription = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${world.noteA.publicId}`,
      headers,
      body: { description: JSON.stringify({ type: "doc", content: [] }) },
    });
    expect(clearedRichDescription.status).toBe(200);
    const clearedRichTextReferences = await dispatch(runtime, {
      method: "GET",
      path: `/v1/media/${media.id}/references`,
      headers,
    });
    expect(clearedRichTextReferences.body).toMatchObject({ items: [] });

    const updated = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/media/${media.id}`,
      headers,
      body: { caption: "Updated caption" },
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
      caption: "Updated caption",
      accessPolicy: "public",
      schoolId: world.schoolA.publicId,
    });

    // References follow saved content; there is no way to write them directly.
    const manual = await dispatch(runtime, {
      method: "PUT",
      path: `/v1/media/${media.id}/references`,
      headers,
      body: { references: [] },
    });
    expect(manual.status).toBe(403);
    const reattached = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${world.noteA.publicId}`,
      headers,
      body: { featuredImage: { mediaId: media.id, url: canonicalUrl } },
    });
    expect(reattached.status).toBe(200);

    const fetched = await dispatch(runtime, {
      method: "GET",
      path: `/v1/media/${media.id}`,
      headers,
    });
    expect(fetched.body).toMatchObject({ usageCount: 1 });
    const located = await dispatch(runtime, {
      method: "GET",
      path: `/v1/media/${media.id}/references`,
      headers,
    });
    expect(located.body).toMatchObject({
      items: [{ resourceType: "product_artwork", resourceId: world.noteA.publicId }],
    });

    const inUseDelete = await dispatch(runtime, {
      method: "DELETE",
      path: `/v1/media/${media.id}`,
      headers,
    });
    expect(inUseDelete.status).toBe(409);
    expect(inUseDelete.body).toMatchObject({
      code: "conflict",
      details: { reason: "media_in_use" },
    });

    const mediaRows = await runtime.db
      .select({ mediaLitId: schema.media.mediaLitId })
      .from(schema.media)
      .where(eq(schema.media.publicId, media.id));
    expect(mediaRows).toHaveLength(1);
    await runtime.close();
  });

  it("delivers private lesson media only after learner access is granted", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const adminHeaders = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };

    const authorization = await dispatch(runtime, {
      method: "POST",
      path: "/v1/media/upload-authorizations",
      headers: adminHeaders,
      body: {
        fileName: "course-video.mp4",
        mimeType: "video/mp4",
        byteSize: 2048,
        purpose: "lesson_media",
        accessPolicy: "private",
      },
    });
    const finalized = await dispatch(runtime, {
      method: "POST",
      path: "/v1/media",
      headers: adminHeaders,
      body: {
        ...uploadIds(authorization.body),
        accessPolicy: "private",
      },
    });
    expect(finalized.status).toBe(201);
    const mediaId = (finalized.body as { id: string }).id;

    const freePlan = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${world.noteA.publicId}/plans`,
      headers: adminHeaders,
      body: { name: "Free access", kind: "free", amountMinor: 0 },
    });
    expect(freePlan.status).toBe(201);
    const removePlaceholder = await ensureLiveLesson(runtime, world.noteA.publicId);
    await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${world.noteA.publicId}`,
      headers: adminHeaders,
      body: { status: "published" },
    });
    await removePlaceholder();
    const lesson = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${world.noteA.publicId}/lessons`,
      headers: adminHeaders,
      body: {
        title: "Private video",
        content: {
          type: "doc",
          content: [{ type: "video", attrs: { media: mediaId } }],
        },
        status: "published",
      },
    });
    const lessonId = (lesson.body as { id: string }).id;

    const mediaPath = (schoolPublicId: string) =>
      `/v1/public/${schoolPublicId}/products/${world.noteA.publicId}/lessons/${lessonId}/media/${mediaId}`;
    const publicRead = await dispatch(runtime, {
      method: "GET",
      path: mediaPath(world.schoolA.publicId),
      headers: {},
    });
    expect(publicRead.status).toBe(403);

    const signedUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: {},
      body: {
        schoolId: world.schoolA.publicId,
        email: "private-media-learner@example.com",
        password: "learner-password-1",
        name: "Media Learner",
      },
    });
    const learnerCookie = cookieFrom(signedUp.headers);
    const beforeEnrollment = await dispatch(runtime, {
      method: "GET",
      path: mediaPath(world.schoolA.publicId),
      headers: { cookie: learnerCookie },
    });
    expect(beforeEnrollment.status).toBe(403);

    const enrolled = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/memberships",
      headers: { cookie: learnerCookie, "x-school-id": world.schoolA.publicId },
      body: { productId: world.noteA.publicId },
    });
    expect(enrolled.status).toBe(201);

    const delivered = await dispatch(runtime, {
      method: "GET",
      path: mediaPath(world.schoolA.publicId),
      headers: { cookie: learnerCookie, host: "courselit-api:4000" },
    });
    expect(delivered.status).toBe(200);
    expect(delivered.body).toMatchObject({
      id: mediaId,
      fileName: "course-video.mp4",
      mimeType: "video/mp4",
      url: expect.stringContaining("media.test/assets/"),
    });
    expect(delivered.body).not.toHaveProperty("mediaLitId");

    // The learner session only applies on its own school's path: anonymous
    // callers and other schools' paths never get the enrolled view.
    const anonymousAfterEnrollment = await dispatch(runtime, {
      method: "GET",
      path: mediaPath(world.schoolA.publicId),
      headers: {},
    });
    expect(anonymousAfterEnrollment.status).toBe(403);
    const viaOtherSchool = await dispatch(runtime, {
      method: "GET",
      path: mediaPath(world.schoolB.publicId),
      headers: { cookie: learnerCookie },
    });
    expect(viaOtherSchool.status).toBe(404);
    const enrolledDetail = await dispatch(runtime, {
      method: "GET",
      path: `/v1/public/${world.schoolA.publicId}/products/${world.noteA.publicId}`,
      headers: { cookie: learnerCookie },
    });
    expect(enrolledDetail.body).toMatchObject({ enrolled: true });
    await runtime.close();
  });

  it("limits branding images to small image files, for uploads and library picks", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      const headers = {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      };
      const authorize = (body: Record<string, unknown>) =>
        dispatch(runtime, {
          method: "POST",
          path: "/v1/media/upload-authorizations",
          headers,
          body: { accessPolicy: "public", ...body },
        });
      const upload = async (body: Record<string, unknown>) => {
        const authorization = await authorize(body);
        expect(authorization.status).toBe(201);
        const finalized = await dispatch(runtime, {
          method: "POST",
          path: "/v1/media",
          headers,
          body: {
            ...uploadIds(authorization.body),
            accessPolicy: "public",
          },
        });
        expect(finalized.status).toBe(201);
        return finalized.body as { id: string; canonicalUrl: string };
      };

      for (const [body, reason] of [
        [
          {
            fileName: "logo.png",
            mimeType: "image/png",
            byteSize: SCHOOL_BRANDING_IMAGE_MAX_BYTES + 1,
          },
          "file_too_large",
        ],
        [
          { fileName: "logo.pdf", mimeType: "application/pdf", byteSize: 1024 },
          "unsupported_branding_type",
        ],
      ] as const) {
        const refused = await authorize({ ...body, purpose: "school_branding" });
        expect(refused.status).toBe(400);
        expect(refused.body).toMatchObject({ details: { reason } });
      }
      const atLimit = await upload({
        fileName: "logo.png",
        mimeType: "image/png",
        byteSize: SCHOOL_BRANDING_IMAGE_MAX_BYTES,
        purpose: "school_branding",
      });
      // Other purposes keep their larger limit.
      const bigCover = await upload({
        fileName: "cover.png",
        mimeType: "image/png",
        byteSize: SCHOOL_BRANDING_IMAGE_MAX_BYTES + 1,
        purpose: "product_artwork",
      });
      const video = await upload({
        fileName: "intro.mp4",
        mimeType: "video/mp4",
        byteSize: 1024,
        purpose: "lesson_media",
      });

      const setLogo = (media: { id: string; canonicalUrl: string }) =>
        dispatch(runtime, {
          method: "PATCH",
          path: "/v1/school/website/branding",
          headers,
          body: { logo: { mediaId: media.id, url: media.canonicalUrl } },
        });
      for (const [media, reason] of [
        [bigCover, "logo_too_large"],
        [video, "logo_not_image"],
      ] as const) {
        const refused = await setLogo(media);
        expect(refused.status).toBe(400);
        expect(refused.body).toMatchObject({ details: { reason } });
      }
      const saved = await setLogo(atLimit);
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({ logo: { mediaId: atLimit.id } });
    } finally {
      await runtime.close();
    }
  });

  it("keeps learner-uploaded profile media out of the default admin library", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const signedUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: {},
      body: {
        schoolId: world.schoolA.publicId,
        email: "profile-media-learner@example.com",
        password: "learner-password-1",
        name: "Profile Media Learner",
      },
    });
    const learnerCookie = cookieFrom(signedUp.headers);
    const authorization = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/profile-media/upload-authorizations",
      headers: { cookie: learnerCookie, "x-school-id": world.schoolA.publicId },
      body: {
        fileName: "profile.png",
        mimeType: "image/png",
        byteSize: 1024,
      },
    });
    expect(authorization.status).toBe(201);
    // The size limit is the one the storefront's uploader enforces (2 MiB),
    // and going over it says so.
    for (const [byteSize, status] of [
      [LEARNER_AVATAR_MAX_BYTES, 201],
      [LEARNER_AVATAR_MAX_BYTES + 1, 400],
    ] as const) {
      const sized = await dispatch(runtime, {
        method: "POST",
        path: "/v1/learner/profile-media/upload-authorizations",
        headers: { cookie: learnerCookie, "x-school-id": world.schoolA.publicId },
        body: { fileName: "big.jpg", mimeType: "image/jpeg", byteSize },
      });
      expect(sized.status).toBe(status);
      if (status === 400) {
        expect(sized.body).toMatchObject({ details: { reason: "file_too_large" } });
      }
    }
    const finalized = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/profile-media",
      headers: { cookie: learnerCookie, "x-school-id": world.schoolA.publicId },
      body: {
        ...uploadIds(authorization.body),
        altText: "Profile photo",
      },
    });
    expect(finalized.status).toBe(201);
    const mediaId = (finalized.body as { id: string }).id;

    const defaultLibrary = await dispatch(runtime, {
      method: "GET",
      path: "/v1/media",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(defaultLibrary.status).toBe(200);
    expect(defaultLibrary.body).toMatchObject({ items: [] });

    const userUploads = await dispatch(runtime, {
      method: "GET",
      path: "/v1/media?category=user_uploads",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(userUploads.status).toBe(200);
    expect(userUploads.body).toMatchObject({
      items: [{ id: mediaId, category: "user_uploads" }],
    });
    await runtime.close();
  });

  it("leaves a file the school already keeps in place when it is finalized again", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    // Like the real service: a stored file can be inspected and discarded by its id.
    class StoredFilesClient extends MemoryMediaLitClient {
      discarded: string[] = [];
      override async inspectUpload(input: { schoolId: string; uploadId: string }) {
        return this.getAsset({ ...input, mediaLitId: input.uploadId }).catch(() =>
          super.inspectUpload(input),
        );
      }
      override async discardUpload(input: { schoolId: string; uploadId: string }) {
        this.discarded.push(input.uploadId);
        await this.deleteAsset({ ...input, mediaLitId: input.uploadId });
        await super.discardUpload(input);
      }
    }
    const mediaLit = new StoredFilesClient(() => clock.now());
    const runtime = await createPgliteRuntime({ clock, mediaLit });
    const world = await seedWorld(runtime, clock);
    const staff = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const authorized = await dispatch(runtime, {
      method: "POST",
      path: "/v1/media/upload-authorizations",
      headers: staff,
      body: {
        fileName: "handbook.pdf",
        mimeType: "application/pdf",
        byteSize: 4096,
        purpose: "downloadable_file",
        accessPolicy: "private",
      },
    });
    expect(authorized.status).toBe(201);
    const saved = await dispatch(runtime, {
      method: "POST",
      path: "/v1/media",
      headers: staff,
      body: {
        ...uploadIds(authorized.body),
        altText: "",
        caption: "",
        accessPolicy: "private",
      },
    });
    expect(saved.status).toBe(201);
    const [row] = await runtime.db.select().from(schema.media);
    const signedUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: {},
      body: {
        schoolId: world.schoolA.publicId,
        email: "same-file@example.com",
        password: "learner-password-1",
        name: "Same File",
      },
    });
    const learner = {
      cookie: cookieFrom(signedUp.headers),
      "x-school-id": world.schoolA.publicId,
    };
    expect(
      await dispatch(runtime, {
        method: "POST",
        path: "/v1/learner/profile-media",
        headers: learner,
        body: { uploadId: row!.mediaLitId, altText: "" },
      }),
    ).toMatchObject({
      status: 409,
      body: { details: { reason: "media_already_registered" } },
    });
    expect(mediaLit.discarded).toEqual([]);
    expect(
      await mediaLit.getAsset({
        schoolId: world.schoolA.id,
        mediaLitId: row!.mediaLitId,
      }),
    ).toMatchObject({ fileName: "handbook.pdf" });

    // A new upload that isn't usable as a profile photo is still cleaned up.
    const pending = await mediaLit.authorizeUpload({
      schoolId: world.schoolA.id,
      fileName: "notes.pdf",
      mimeType: "application/pdf",
      byteSize: 10,
      purpose: "product_artwork",
      accessPolicy: "private",
      expiresAt: new Date(clock.now().getTime() + 60_000),
    });
    expect(
      await dispatch(runtime, {
        method: "POST",
        path: "/v1/learner/profile-media",
        headers: learner,
        body: { uploadId: pending.uploadId, altText: "" },
      }),
    ).toMatchObject({ status: 400 });
    expect(mediaLit.discarded).toEqual([pending.uploadId]);
    await runtime.close();
  });

  it("enforces media permissions and tenant isolation, then deletes unused media", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const ownerHeaders = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const memberHeaders = {
      cookie: world.member.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const authorization = await dispatch(runtime, {
      method: "POST",
      path: "/v1/media/upload-authorizations",
      headers: ownerHeaders,
      body: {
        fileName: "manual.pdf",
        mimeType: "application/pdf",
        byteSize: 512,
        purpose: "downloadable_file",
      },
    });
    const media = await dispatch(runtime, {
      method: "POST",
      path: "/v1/media",
      headers: ownerHeaders,
      body: uploadIds(authorization.body),
    });
    const mediaId = (media.body as { id: string }).id;

    const memberDelete = await dispatch(runtime, {
      method: "DELETE",
      path: `/v1/media/${mediaId}`,
      headers: memberHeaders,
    });
    expect(memberDelete.status).toBe(403);

    const otherSchool = await dispatch(runtime, {
      method: "GET",
      path: `/v1/media/${mediaId}`,
      headers: { ...ownerHeaders, "x-school-id": world.schoolB.publicId },
    });
    expect(otherSchool.status).toBe(404);

    const deleted = await dispatch(runtime, {
      method: "DELETE",
      path: `/v1/media/${mediaId}`,
      headers: ownerHeaders,
    });
    expect(deleted.status).toBe(204);
    expect(
      await runtime.db
        .select()
        .from(schema.media)
        .where(eq(schema.media.publicId, mediaId)),
    ).toHaveLength(0);
    const audit = await runtime.db
      .select({ action: schema.auditEvents.action })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.resourceId, mediaId));
    expect(audit.map((event) => event.action)).toEqual(
      expect.arrayContaining(["media.created", "media.deleted"]),
    );
    await runtime.close();
  });

  it("allows staff memberships with media:manage to manage media assets", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const [memberAccount] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, world.schoolA.id),
          eq(schema.schoolAccounts.userId, world.member.id),
        ),
      );
    await runtime.db
      .update(schema.memberships)
      .set({
        permissions: ["media:write"],
      })
      .where(
        and(
          eq(schema.memberships.schoolId, world.schoolA.id),
          eq(schema.memberships.schoolAccountId, memberAccount!.id),
        ),
      );

    const response = await dispatch(runtime, {
      method: "POST",
      path: "/v1/media/upload-authorizations",
      headers: {
        cookie: world.member.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: {
        fileName: "staff-asset.png",
        mimeType: "image/png",
        byteSize: 1024,
        purpose: "product_artwork",
      },
    });

    expect(response.status).toBe(201);
    await runtime.close();
  });

  it("proxies authenticated Unsplash searches without exposing the access key", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const queries: Array<string | undefined> = [];
    const runtime = await createPgliteRuntime({
      clock,
      unsplash: {
        search: async (query) => {
          queries.push(query);
          return {
            configured: true,
            items: [
              {
                id: "photo_1",
                url: "https://images.unsplash.com/photo_1",
                thumbUrl: "https://images.unsplash.com/photo_1?w=200",
                alt: "A course workspace",
                photographer: "CourseLit Test",
              },
            ],
          };
        },
      },
    });
    const world = await seedWorld(runtime, clock);
    const response = await dispatch(runtime, {
      method: "GET",
      path: "/v1/media/unsplash?q=workspace",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      configured: true,
      items: [{ id: "photo_1", photographer: "CourseLit Test" }],
    });
    expect(queries).toEqual(["workspace"]);
    await runtime.close();
  });

  it("deletes a file only when it is the entry's own", async () => {
    const deletedAssets: string[] = [];
    const groups = new Map<string, string | null>();
    const mediaLit = new (class extends MemoryMediaLitClient {
      override async deleteAsset(input: { schoolId: string; mediaLitId: string }) {
        deletedAssets.push(input.mediaLitId);
      }
      override async getAsset(input: { schoolId: string; mediaLitId: string }) {
        const group = groups.get(input.mediaLitId);
        if (group === undefined) throw new Error("medialit_request_failed_404");
        return schoolAsset(input.mediaLitId, group);
      }
    })();
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, mediaLit });
    const world = await seedWorld(runtime, clock);
    const add = async (name: string, recorded: string | null, reported?: string | null) => {
      if (reported !== undefined) groups.set(name, reported);
      const now = clock.now();
      await runtime.db.insert(schema.media).values({
        id: crypto.randomUUID(),
        publicId: `med_${name}`,
        schoolId: world.schoolA.id,
        mediaLitId: name,
        mediaLitGroup: recorded,
        canonicalUrl: `https://cdn.example.com/${name}`,
        fileName: name,
        mimeType: "image/png",
        byteSize: 10,
        kind: "image",
        accessPolicy: "public",
        createdAt: now,
        updatedAt: now,
      });
    };
    await add("own", null, world.schoolA.id);
    await add("moved", "old-school", "old-school");
    await add("moved-ungrouped", "old-school", null);
    await add("elsewhere", null, "another-school");
    await add("gone", "old-school");
    for (const name of ["own", "moved", "moved-ungrouped", "elsewhere", "gone"]) {
      const response = await dispatch(runtime, {
        method: "DELETE",
        path: `/v1/media/med_${name}`,
        headers: {
          cookie: world.owner.sessionCookie,
          "x-school-id": world.schoolA.publicId,
        },
      });
      expect(response.status).toBeLessThan(300);
    }
    expect(deletedAssets).toEqual(["own", "moved", "moved-ungrouped"]);
    expect(await runtime.db.select().from(schema.media)).toEqual([]);
    await runtime.close();
  });

  it("keeps a file in the library when it can't be deleted", async () => {
    let down = true;
    const mediaLit = new (class extends MemoryMediaLitClient {
      override async deleteAsset() {
        if (down) throw new Error("medialit_request_failed_503");
      }
      override async getAsset(input: { schoolId: string; mediaLitId: string }) {
        return schoolAsset(input.mediaLitId, input.schoolId);
      }
    })();
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, mediaLit });
    const world = await seedWorld(runtime, clock);
    const now = clock.now();
    await runtime.db.insert(schema.media).values({
      id: crypto.randomUUID(),
      publicId: "med_stays",
      schoolId: world.schoolA.id,
      mediaLitId: "ml_stays",
      canonicalUrl: "https://cdn.example.com/stays",
      fileName: "stays",
      mimeType: "image/png",
      byteSize: 10,
      kind: "image",
      accessPolicy: "public",
      createdAt: now,
      updatedAt: now,
    });
    const remove = () =>
      dispatch(runtime, {
        method: "DELETE",
        path: "/v1/media/med_stays",
        headers: {
          cookie: world.owner.sessionCookie,
          "x-school-id": world.schoolA.publicId,
        },
      });
    expect((await remove()).status).toBe(500);
    expect((await runtime.db.select().from(schema.media))[0]?.status).toBe("active");
    down = false;
    expect((await remove()).status).toBeLessThan(300);
    expect(await runtime.db.select().from(schema.media)).toEqual([]);
    await runtime.close();
  });

  it("deletes media only a deleted product used", async () => {
    const deletedAssets: string[] = [];
    const mediaLit = new (class extends MemoryMediaLitClient {
      override async deleteAsset(input: { schoolId: string; mediaLitId: string }) {
        deletedAssets.push(input.mediaLitId);
      }
      override async getAsset(input: { schoolId: string; mediaLitId: string }) {
        return schoolAsset(input.mediaLitId, input.schoolId);
      }
    })();
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, mediaLit });
    const world = await seedWorld(runtime, clock);
    const headers = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const call = (method: string, path: string, body?: unknown) =>
      dispatch(runtime, { method, path, headers, body });
    const addMedia = async (
      name: string,
      mimeType: string,
      kind: "image" | "video",
    ) => {
      const now = clock.now();
      await runtime.db.insert(schema.media).values({
        id: crypto.randomUUID(),
        publicId: `med_${name}`,
        schoolId: world.schoolA.id,
        mediaLitId: `ml_${name}`,
        canonicalUrl: `https://cdn.example.com/${name}`,
        fileName: name,
        mimeType,
        byteSize: 10,
        kind,
        accessPolicy: "public",
        createdAt: now,
        updatedAt: now,
      });
    };
    await addMedia("cover", "image/png", "image");
    await addMedia("video", "video/mp4", "video");
    await addMedia("shared", "image/png", "image");

    const cover = await call("PATCH", `/v1/products/${world.noteA.publicId}`, {
      featuredImage: { mediaId: "med_cover", url: "https://cdn.example.com/cover" },
    });
    expect(cover.status).toBe(200);
    const fileLesson = await call(
      "POST",
      `/v1/products/${world.noteA.publicId}/lessons`,
      {
        title: "Handout",
        content: {
          type: "doc",
          content: [{ type: "file", attrs: { media: "med_shared" } }],
        },
      },
    );
    expect(fileLesson.status).toBe(201);
    const lesson = await call("POST", `/v1/products/${world.noteA.publicId}/lessons`, {
      title: "Video",
      content: {
        type: "doc",
        content: [{ type: "video", attrs: { media: "med_video" } }],
      },
    });
    expect(lesson.status).toBe(201);
    // A blog post also uses the shared image, so it outlives the product.
    const blog = await call("POST", "/v1/school/website/blogs", { title: "Shared" });
    await call(
      "PATCH",
      `/v1/school/website/blogs/${(blog.body as { id: string }).id}`,
      {
        content: {
          type: "doc",
          content: [
            { type: "image", attrs: { src: "https://cdn.example.com/shared" } },
          ],
        },
      },
    );

    expect((await call("DELETE", `/v1/products/${world.noteA.publicId}`)).status).toBe(
      200,
    );
    expect(deletedAssets.sort()).toEqual(["ml_cover", "ml_video"]);
    const remaining = await runtime.db
      .select({ publicId: schema.media.publicId })
      .from(schema.media)
      .where(eq(schema.media.schoolId, world.schoolA.id));
    expect(remaining.map((row) => row.publicId)).toContain("med_shared");
    expect(remaining.map((row) => row.publicId)).not.toContain("med_cover");
    expect(remaining.map((row) => row.publicId)).not.toContain("med_video");
    await runtime.close();
  });
});
