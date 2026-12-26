import { describe, expect, it } from "bun:test";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./test-learner-auth.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { textDoc } from "./test-content.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

describe.serial("certificates", () => {
  it("saves one media asset when it is used for both certificate image roles", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-03T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const adminHeaders = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
      "x-request-id": "req_certificate_media",
    };

    const createdProduct = await dispatch(runtime, {
      method: "POST",
      path: "/v1/products",
      headers: adminHeaders,
      body: { title: "Certificate media course" },
    });
    expect(createdProduct.status).toBe(201);
    const productId = (createdProduct.body as { id: string }).id;
    const product = await runtime.db
      .select({ id: schema.products.id })
      .from(schema.products)
      .where(eq(schema.products.publicId, productId))
      .limit(1);
    const mediaInternalId = uuidv7(clock);
    const mediaId = createPublicId("med", clock);
    await runtime.db.insert(schema.media).values({
      id: mediaInternalId,
      publicId: mediaId,
      schoolId: world.schoolA.id,
      mediaLitId: "certificate-media-asset",
      canonicalUrl: "https://media.test/certificate.png",
      thumbnailUrl: null,
      fileName: "certificate.png",
      mimeType: "image/png",
      byteSize: 12,
      width: null,
      height: null,
      kind: "image",
      altText: "",
      caption: "",
      accessPolicy: "public",
      status: "active",
      createdBy: world.owner.id,
      createdBySchoolAccountId: null,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });

    const saved = await dispatch(runtime, {
      method: "PUT",
      path: `/v1/products/${productId}/certificate-template`,
      headers: adminHeaders,
      body: {
        title: "Certificate of Completion",
        subtitle: "This certificate is awarded to",
        description: "for completing the course.",
        signatureName: "Instructor Name",
        signatureDesignation: "Course Instructor",
        signatureImageId: mediaId,
        logoId: mediaId,
      },
    });
    expect(saved.status).toBe(200);

    const template = await runtime.db
      .select({ id: schema.certificateTemplates.id })
      .from(schema.certificateTemplates)
      .where(eq(schema.certificateTemplates.productId, product[0]!.id))
      .limit(1);
    const references = await runtime.db
      .select({ mediaId: schema.mediaReferences.mediaId })
      .from(schema.mediaReferences)
      .where(eq(schema.mediaReferences.resourceInternalId, template[0]!.id));
    expect(references).toEqual([{ mediaId: mediaInternalId }]);
    await runtime.close();
  });

  it("keeps counting a finisher of a course without certificates when it gains a lesson", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-02T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const headers = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const send = async (
      method: "GET" | "POST" | "PATCH",
      path: string,
      body?: unknown,
      as: Record<string, string> = headers,
    ) => {
      const response = await dispatch(runtime, { method, path, headers: as, body });
      expect(response.status).toBeLessThan(300);
      return response;
    };
    const product = await send("POST", "/v1/products", { title: "No certificate" });
    const productId = (product.body as { id: string }).id;
    await send("POST", `/v1/products/${productId}/plans`, {
      name: "Free access",
      kind: "free",
      amountMinor: 0,
    });
    const removePlaceholder = await ensureLiveLesson(runtime, productId);
    await send("PATCH", `/v1/products/${productId}`, { status: "published" });
    await removePlaceholder();
    const addLesson = async (title: string) => {
      const lesson = await send("POST", `/v1/products/${productId}/lessons`, {
        title,
        content: textDoc("Read this"),
      });
      const { id } = lesson.body as { id: string };
      await send("PATCH", `/v1/lessons/${id}`, { status: "published" });
      return id;
    };
    const completions = async () => {
      const response = await send("GET", `/v1/products/${productId}/analytics?range=7d`);
      return (response.body as { completions: { count: number } }).completions.count;
    };

    const first = await addLesson("First");
    const signedUp = await send(
      "POST",
      "/v1/learner/auth/sign-up",
      {
        schoolId: world.schoolA.publicId,
        email: "finisher@example.com",
        password: "learner-password-1",
        name: "Finisher",
      },
      { "x-school-id": world.schoolA.publicId },
    );
    const learner = {
      cookie: signedUp.headers?.["Set-Cookie"] as string,
      "x-school-id": world.schoolA.publicId,
    };
    await send("POST", "/v1/learner/memberships", { productId }, learner);
    expect(await completions()).toBe(0);
    const done = await send("POST", `/v1/learner/lessons/${first}/complete`, {}, learner);
    expect(done.body).toMatchObject({ courseCompleted: true, certificateId: null });
    expect(await completions()).toBe(1);

    const second = await addLesson("Second");
    expect(await completions()).toBe(1);
    await send("POST", `/v1/learner/lessons/${second}/complete`, {}, learner);
    expect(await completions()).toBe(1);

    // Someone whose account is gone no longer counts.
    await runtime.db
      .delete(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.email, "finisher@example.com"));
    expect(await completions()).toBe(0);
    await runtime.close();
  });

  it("issues one certificate when the learner completes every published lesson", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-02T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const adminHeaders = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
      "x-request-id": "req_certificate",
    };

    const createdProduct = await dispatch(runtime, {
      method: "POST",
      path: "/v1/products",
      headers: adminHeaders,
      body: { title: "Completion course", description: "Learn" },
    });
    expect(createdProduct.status).toBe(201);
    const productId = (createdProduct.body as { id: string }).id;
    await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${productId}/plans`,
      headers: adminHeaders,
      body: { name: "Free access", kind: "free", amountMinor: 0 },
    });
    const removePlaceholder = await ensureLiveLesson(runtime, productId);
    await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/products/${productId}`,
      headers: adminHeaders,
      body: { status: "published", certificate: true },
    });
    await removePlaceholder();
    const productTemplate = await dispatch(runtime, {
      method: "PUT",
      path: `/v1/products/${productId}/certificate-template`,
      headers: adminHeaders,
      body: {
        title: "Course completion",
        subtitle: "This certifies that",
        description: "Completed every lesson.",
        signatureName: "Anita Simpson",
        signatureDesignation: "Instructor",
        signatureImageId: null,
        logoId: null,
      },
    });
    expect(productTemplate.status).toBe(200);
    expect(productTemplate.body).toMatchObject({
      productId,
      title: "Course completion",
      description: "Completed every lesson.",
      signatureName: "Anita Simpson",
    });
    const productTemplateId = (productTemplate.body as { id: string }).id;
    const loadedProductTemplate = await dispatch(runtime, {
      method: "GET",
      path: `/v1/products/${productId}/certificate-template`,
      headers: adminHeaders,
    });
    expect(loadedProductTemplate.status).toBe(200);
    expect(loadedProductTemplate.body).toMatchObject({ id: productTemplateId });
    const createdLesson = await dispatch(runtime, {
      method: "POST",
      path: `/v1/products/${productId}/lessons`,
      headers: adminHeaders,
      body: { title: "First lesson", content: textDoc("Start here") },
    });
    expect(createdLesson.status).toBe(201);
    const lessonId = (createdLesson.body as { id: string }).id;
    await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/lessons/${lessonId}`,
      headers: adminHeaders,
      body: { status: "published" },
    });

    const template = await dispatch(runtime, {
      method: "POST",
      path: "/v1/certificate-templates",
      headers: adminHeaders,
      body: {
        name: "Standard certificate",
        template: { title: "Certificate of completion" },
      },
    });
    expect(template.status).toBe(201);

    const signedUp = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/auth/sign-up",
      headers: { "x-school-id": world.schoolA.publicId },
      body: {
        schoolId: world.schoolA.publicId,
        email: "learner@example.com",
        password: "learner-password-1",
        name: "Course Learner",
      },
    });
    expect(signedUp.status).toBe(201);
    const learnerCookie = signedUp.headers?.["Set-Cookie"];
    expect(learnerCookie).toBeString();
    const learnerHeaders = {
      cookie: learnerCookie as string,
      "x-school-id": world.schoolA.publicId,
    };

    const membership = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/memberships",
      headers: learnerHeaders,
      body: { productId },
    });
    expect(membership.status).toBe(201);
    const membershipId = (membership.body as { id: string }).id;
    const membershipRows = await runtime.db
      .select({ status: schema.learnerMemberships.status })
      .from(schema.learnerMemberships)
      .where(eq(schema.learnerMemberships.publicId, membershipId));
    expect(membershipRows).toEqual([{ status: "active" }]);

    const firstCompletion = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/lessons/${lessonId}/complete`,
      headers: learnerHeaders,
      body: {},
    });
    expect(firstCompletion.status).toBe(200);
    const certificateId = (firstCompletion.body as { certificateId: string })
      .certificateId;
    expect(firstCompletion.body).toMatchObject({
      courseCompleted: true,
      certificateId,
    });
    expect(certificateId).toMatch(/^cert_/);
    const issuedRows = await runtime.db
      .select({ templateId: schema.certificates.templateId })
      .from(schema.certificates)
      .where(eq(schema.certificates.publicId, certificateId));
    expect(issuedRows[0]?.templateId).not.toBeNull();
    // The activity names the course by its public id, like enrolment does.
    const [issuedActivity] = await runtime.db
      .select({
        entityId: schema.activities.entityId,
        metadata: schema.activities.metadata,
      })
      .from(schema.activities)
      .where(eq(schema.activities.type, "certificate_issued"));
    expect(issuedActivity).toMatchObject({
      entityId: productId,
      metadata: { certificateId },
    });

    const repeatedCompletion = await dispatch(runtime, {
      method: "POST",
      path: `/v1/learner/lessons/${lessonId}/complete`,
      headers: learnerHeaders,
      body: {},
    });
    expect(repeatedCompletion.status).toBe(200);
    expect(repeatedCompletion.body).toMatchObject({
      courseCompleted: true,
      certificateId,
    });

    const certificates = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/certificates",
      headers: learnerHeaders,
    });
    expect(certificates.status).toBe(200);
    expect(certificates.body).toMatchObject({
      items: [
        {
          id: certificateId,
          productId,
          learnerName: "Course Learner",
          productTitle: "Completion course",
        },
      ],
    });
    const verificationId = (
      certificates.body as { items: Array<{ verificationId: string }> }
    ).items[0]!.verificationId;

    const verified = await dispatch(runtime, {
      method: "GET",
      path: `/v1/public/${world.schoolA.publicId}/certificates/${verificationId}`,
      headers: {},
    });
    expect(verified.status).toBe(200);
    expect(verified.body).toMatchObject({
      id: certificateId,
      verificationId,
      schoolName: "School A",
      title: "Course completion",
      subtitle: "This certifies that",
      description: "Completed every lesson.",
      signatureName: "Anita Simpson",
    });
    expect(verified.body).not.toHaveProperty("email");
    // Anyone with the link can read this, so internal IDs stay out (#1024).
    for (const internalField of ["schoolId", "productId", "learnerId", "revokedAt"]) {
      expect(verified.body).not.toHaveProperty(internalField);
    }

    const blankTemplate = await dispatch(runtime, {
      method: "PUT",
      path: `/v1/products/${productId}/certificate-template`,
      headers: adminHeaders,
      body: {
        title: "",
        subtitle: "",
        description: "",
        signatureName: "",
        signatureDesignation: "",
        signatureImageId: null,
        logoId: null,
      },
    });
    expect(blankTemplate.status).toBe(200);

    const verifiedWithBlankTemplate = await dispatch(runtime, {
      method: "GET",
      path: `/v1/public/${world.schoolA.publicId}/certificates/${verificationId}`,
      headers: {},
    });
    expect(verifiedWithBlankTemplate.status).toBe(200);
    expect(verifiedWithBlankTemplate.body).toMatchObject({
      title: "Certificate of Completion",
      subtitle: "This certificate is awarded to",
      description: "for completing the course.",
      signatureName: "Owner",
      signatureDesignation: null,
    });

    const publicCertificate = await runtime.db
      .select({ publicId: schema.certificates.publicId })
      .from(schema.certificates)
      .where(eq(schema.certificates.publicId, certificateId));
    expect(publicCertificate).toEqual([{ publicId: certificateId }]);

    const verifiedByCertificateId = await dispatch(runtime, {
      method: "GET",
      path: `/v1/public/${world.schoolA.publicId}/certificates/${certificateId}`,
      headers: {},
    });
    expect(verifiedByCertificateId.status).toBe(200);
    expect(verifiedByCertificateId.body).toMatchObject({
      id: certificateId,
      verificationId,
    });

    // Another school's website doesn't vouch for it.
    for (const id of [verificationId, certificateId]) {
      const elsewhere = await dispatch(runtime, {
        method: "GET",
        path: `/v1/public/${world.schoolB.publicId}/certificates/${id}`,
        headers: {},
      });
      expect(elsewhere.status).toBe(404);
    }

    const otherSchoolTemplates = await dispatch(runtime, {
      method: "GET",
      path: "/v1/certificate-templates",
      headers: { ...adminHeaders, "x-school-id": world.schoolB.publicId },
    });
    expect(otherSchoolTemplates.status).toBe(200);
    expect(otherSchoolTemplates.body).toEqual({ items: [] });
    await runtime.close();
  });

  describe("when the last unfinished lesson goes away", () => {
    /** A live course with three lessons, of which the learner finished two. */
    async function almostFinished(certificate: boolean) {
      const clock = freezeRuntimeClock(new Date("2026-03-02T00:00:00.000Z"));
      const runtime = await createPgliteRuntime({ clock });
      const world = await seedWorld(runtime, clock);
      const school = { "x-school-id": world.schoolA.publicId };
      const send = async (
        method: "POST" | "PATCH" | "DELETE",
        path: string,
        body?: unknown,
        cookie = world.owner.sessionCookie,
      ) => {
        const response = await dispatch(runtime, {
          method,
          path,
          headers: { ...school, ...(cookie ? { cookie } : {}) },
          body,
        });
        expect(response.status).toBeLessThan(300);
        return response;
      };
      const product = await send("POST", "/v1/products", { title: "Shrinking course" });
      const productId = (product.body as { id: string }).id;
      await send("POST", `/v1/products/${productId}/plans`, {
        name: "Free access",
        kind: "free",
        amountMinor: 0,
      });
      const lessonIds: string[] = [];
      for (const title of ["One", "Two", "Three"]) {
        const lesson = await send("POST", `/v1/products/${productId}/lessons`, {
          title,
          content: textDoc("Read this"),
          status: "published",
        });
        lessonIds.push((lesson.body as { id: string }).id);
      }
      await send("PATCH", `/v1/products/${productId}`, {
        status: "published",
        certificate,
      });
      const signedUp = await send(
        "POST",
        "/v1/learner/auth/sign-up",
        {
          schoolId: world.schoolA.publicId,
          email: "almost@example.com",
          password: "learner-password-1",
          name: "Almost There",
        },
        "",
      );
      const learner = signedUp.headers?.["Set-Cookie"] as string;
      await send("POST", "/v1/learner/memberships", { productId }, learner);
      for (const id of lessonIds.slice(0, 2)) {
        await send("POST", `/v1/learner/lessons/${id}/complete`, {}, learner);
      }
      const issued = () => runtime.db.select().from(schema.certificates);
      return { runtime, send, lessonIds, issued };
    }

    it("issues the certificate when it is moved to drafts, once", async () => {
      const { runtime, send, lessonIds, issued } = await almostFinished(true);
      expect(await issued()).toHaveLength(0);
      await send("PATCH", `/v1/lessons/${lessonIds[2]}`, { status: "draft" });
      expect(await issued()).toHaveLength(1);
      const completed = await runtime.db
        .select()
        .from(schema.activities)
        .where(eq(schema.activities.type, "course_completed"));
      expect(completed).toHaveLength(1);
      await send("PATCH", `/v1/lessons/${lessonIds[1]}`, { status: "draft" });
      expect(await issued()).toHaveLength(1);
      await runtime.close();
    });

    it("issues the certificate when it is deleted", async () => {
      const { runtime, send, lessonIds, issued } = await almostFinished(true);
      await send("DELETE", `/v1/lessons/${lessonIds[2]}`);
      expect(await issued()).toHaveLength(1);
      await runtime.close();
    });

    it("issues nothing while another live lesson is unfinished", async () => {
      const { runtime, send, lessonIds, issued } = await almostFinished(true);
      await send("PATCH", `/v1/lessons/${lessonIds[0]}`, { status: "draft" });
      await send("DELETE", `/v1/lessons/${lessonIds[1]}`);
      expect(await issued()).toHaveLength(0);
      // With no live lesson left, nobody has finished anything.
      await send("DELETE", `/v1/lessons/${lessonIds[2]}`);
      expect(await issued()).toHaveLength(0);
      await runtime.close();
    });

    it("issues nothing when the course has certificates off", async () => {
      const { runtime, send, lessonIds, issued } = await almostFinished(false);
      await send("PATCH", `/v1/lessons/${lessonIds[2]}`, { status: "draft" });
      expect(await issued()).toHaveLength(0);
      await runtime.close();
    });

    it("issues nothing to a learner whose access ended", async () => {
      const { runtime, send, lessonIds, issued } = await almostFinished(true);
      await runtime.db
        .update(schema.learnerMemberships)
        .set({ status: "expired" })
        .where(eq(schema.learnerMemberships.entityType, "product"));
      await send("DELETE", `/v1/lessons/${lessonIds[2]}`);
      expect(await issued()).toHaveLength(0);
      await runtime.close();
    });

    it("issues nothing while the course itself is a draft", async () => {
      const { runtime, send, lessonIds, issued } = await almostFinished(true);
      await runtime.db.update(schema.products).set({ status: "draft" });
      await send("DELETE", `/v1/lessons/${lessonIds[2]}`);
      expect(await issued()).toHaveLength(0);
      await runtime.close();
    });
  });
});
