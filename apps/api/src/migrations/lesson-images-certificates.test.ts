import { describe, expect, it } from "bun:test";
import type { Bundle } from "@courselit/migration-bundle";
import { eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "../runtime.js";
import { importMainLesson } from "./lesson-pages.js";
import { importSchoolBundle } from "./school-import.js";
import { parseV0ImageUrl } from "./v0-media.js";

const DOMAIN_ID = "65a000000000000000000001";
const IMAGE_ID = "Abc_def-0123456789ABCDEFGHIJ0123456789xy";
const IMAGE_URL = `https://cdn.medialit.example/abcdefgh12345678/1/${IMAGE_ID}/main.png`;
const UNSPLASH = "https://images.unsplash.com/photo-1";

function image(src: string, alt = "") {
  return { type: "image", attrs: { src, alt, title: null } };
}

const TEXT = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Look:" }] },
    image(IMAGE_URL, "A diagram"),
    { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "again" }] }] }] },
    image(IMAGE_URL),
    image(UNSPLASH, "Photo"),
    image("https://elsewhere.example/pic.png", "Elsewhere"),
  ],
};

function v0Image(mediaId: string) {
  return {
    mediaId,
    file: `https://cdn.medialit.example/x/${mediaId}/main.png`,
    mimeType: "image/png",
    originalFileName: `${mediaId}.png`,
    size: 10,
    access: "public",
  };
}

function bundle(): Bundle {
  const collections: Record<string, unknown[]> = {
    domains: [{ _id: { $oid: DOMAIN_ID }, name: "moved-school", email: "owner@example.com", settings: { title: "Moved" } }],
    users: [
      { _id: { $oid: "65a000000000000000000010" }, userId: "owner-user", domain: { $oid: DOMAIN_ID }, email: "owner@example.com", name: "Owner", permissions: ["course:manage", "site:manage"] },
      { _id: { $oid: "65a000000000000000000011" }, userId: "learner-user", domain: { $oid: DOMAIN_ID }, email: "learner@example.com", name: "Learner", permissions: ["course:enroll"] },
    ],
    courses: [
      {
        _id: { $oid: "65a000000000000000000040" },
        courseId: "course-1",
        domain: { $oid: DOMAIN_ID },
        title: "Course",
        slug: "course",
        type: "course",
        creatorId: "owner-user",
        published: true,
        privacy: "public",
        certificate: true,
        groups: [{ _id: "group-1", name: "Section", rank: 1, lessonsOrder: ["lesson-1"] }],
        lessons: ["lesson-1"],
      },
    ],
    lessons: [
      { lessonId: "lesson-1", courseId: "course-1", groupId: "group-1", domain: { $oid: DOMAIN_ID }, title: "Text", type: "text", content: TEXT, published: true },
    ],
    certificatetemplates: [
      {
        _id: { $oid: "65a000000000000000000050" },
        templateId: "template-1",
        courseId: "course-1",
        domain: { $oid: DOMAIN_ID },
        title: "Certificate of completion",
        subtitle: "Awarded to",
        description: "For finishing the course",
        signatureName: "Owner",
        signatureDesignation: "Founder",
        signatureImage: v0Image("signature-1"),
        logo: v0Image("logo-1"),
      },
      { _id: { $oid: "65a000000000000000000051" }, templateId: "template-2", courseId: "gone", domain: { $oid: DOMAIN_ID }, title: "Orphan" },
    ],
    certificates: [
      { _id: { $oid: "65a000000000000000000060" }, certificateId: "cert-1", userId: "learner-user", courseId: "course-1", domain: { $oid: DOMAIN_ID }, createdAt: { $date: "2025-06-01T00:00:00.000Z" } },
    ],
  };
  return {
    header: { format: "courselit-v0-bundle", version: 1, createdAt: "2026-12-20T00:00:00.000Z", writtenBy: "test", source: { domainId: DOMAIN_ID, name: "moved-school" } },
    collections: new Map(Object.entries(collections)),
    summary: {},
  } as Bundle;
}

describe("v0 lesson images", () => {
  it("reads a MediaLit file from its URL, and nothing else", () => {
    expect(parseV0ImageUrl(IMAGE_URL, "A diagram")).toEqual({
      mediaLitId: IMAGE_ID,
      url: IMAGE_URL,
      thumbnailUrl: null,
      fileName: "A diagram.png",
      mimeType: "image/png",
      byteSize: 0,
      caption: "",
      accessPolicy: "public",
    });
    expect(parseV0ImageUrl(UNSPLASH)).toBeNull();
    expect(parseV0ImageUrl(`http://cdn.medialit.example/x/${IMAGE_ID}/main.png`)).toBeNull();
    expect(parseV0ImageUrl(`https://cdn.medialit.example/x/${IMAGE_ID}/main.exe`)).toBeNull();
    expect(parseV0ImageUrl("https://cdn.medialit.example/x/short/main.png")).toBeNull();
  });

  it("turns uploaded images into image blocks, and leaves the rest as before", () => {
    const lesson = importMainLesson({ type: "text", content: TEXT, downloadable: false, productKind: "course" })!;
    const images = (lesson.content.content as Array<{ type: string; attrs?: Record<string, unknown> }>).filter(
      (node) => node.type === "image",
    );
    expect(images.map((node) => [node.attrs?.media ?? null, node.attrs?.src ?? null])).toEqual([
      [IMAGE_ID, null],
      [IMAGE_ID, null],
      [null, UNSPLASH],
    ]);
    expect(lesson.images.map((item) => item.mediaLitId)).toEqual([IMAGE_ID, IMAGE_ID]);
    expect(lesson.warnings).toEqual(["external_image_linked"]);
  });
});

describe.serial("v0 lesson images and certificate templates in an import", () => {
  it("catalogs lesson images and moves the course's certificate template", async () => {
    const clock = freezeRuntimeClock(new Date("2026-12-20T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    const db = runtime.db;
    const report = await importSchoolBundle(db, { bundle: bundle(), clock, mode: "apply", oneSchool: true });
    expect(report.status).toBe("imported");
    expect(report.notImported.certificatetemplates).toBeUndefined();
    const step = report.steps.find((item) => item.name === "certificate_templates")!;
    expect(step.counts).toMatchObject({ imported: 1, templates: 1, rejected: 1 });
    expect(step.rejectionByCode).toEqual({ product_mapping_missing: 1 });

    const media = new Map((await db.select().from(schema.media)).map((row) => [row.mediaLitId, row]));
    const [lesson] = await db.select().from(schema.lessons).where(eq(schema.lessons.publicId, "lesson-1"));
    const blocks = (lesson!.content as { content: Array<{ type: string; attrs?: Record<string, unknown> }> }).content;
    const imageBlocks = blocks.filter((node) => node.type === "image");
    expect(imageBlocks.map((node) => node.attrs?.media ?? null)).toEqual([
      media.get(IMAGE_ID)!.publicId,
      media.get(IMAGE_ID)!.publicId,
      null,
    ]);
    expect(media.get(IMAGE_ID)).toMatchObject({ kind: "image", mediaLitGroup: "moved-school", canonicalUrl: IMAGE_URL });

    const [template] = await db.select().from(schema.certificateTemplates);
    expect(JSON.parse(template!.template)).toEqual({
      title: "Certificate of completion",
      subtitle: "Awarded to",
      description: "For finishing the course",
      signatureName: "Owner",
      signatureDesignation: "Founder",
      signatureImageId: media.get("signature-1")!.publicId,
      logoId: media.get("logo-1")!.publicId,
    });
    const [certificate] = await db.select().from(schema.certificates);
    expect(certificate).toMatchObject({ verificationId: "cert-1", templateId: template!.id });

    const uses = (await db.select().from(schema.mediaReferences))
      .map((row) => `${row.resourceType}:${row.resourcePublicId}:${row.parentResourcePublicId ?? ""}`)
      .sort();
    expect(uses).toEqual([
      `certificate_template:${template!.publicId}:logo`,
      `certificate_template:${template!.publicId}:signature_image`,
      "lesson_content:lesson-1:",
    ]);
    await runtime.close();
  });
});
