import { describe, expect, it } from "bun:test";
import type { Bundle } from "@courselit/migration-bundle";
import { asc } from "drizzle-orm";
import * as schema from "../db/schema/index.js";
import { createPgliteRuntime, freezeRuntimeClock } from "../runtime.js";
import { importSchoolBundle } from "./school-import.js";

const DOMAIN_ID = "65a000000000000000000001";
const domain = { $oid: DOMAIN_ID };

/** A v0 school with the kinds of damage real schools have: each should cost
 * a warning, not the record around it. */
function bundle(): Bundle {
  const collections: Record<string, unknown[]> = {
    domains: [
      {
        _id: domain,
        name: "salvaged-school",
        email: "owner@example.com",
        customDomain: "not-a-domain",
        customDomainVerified: true,
        settings: { title: "Salvaged" },
      },
    ],
    users: [
      { _id: { $oid: "65a000000000000000000010" }, userId: "owner-user", domain, email: "owner@example.com", name: "Owner", permissions: ["course:manage", "site:manage"] },
      { _id: { $oid: "65a000000000000000000011" }, userId: "learner-user", domain, email: "learner@example.com", name: "Learner", permissions: ["course:enroll"] },
    ],
    courses: [
      {
        _id: { $oid: "65a000000000000000000040" },
        courseId: "course-1",
        domain,
        title: "Course",
        slug: "course",
        type: "course",
        creatorId: "owner-user",
        published: true,
        privacy: "public",
        groups: [
          { _id: "group-1", name: "Start", rank: 1, lessonsOrder: ["lesson-1", "lesson-2", "lesson-3"] },
          { _id: "group-2", name: "Later", rank: 2, lessonsOrder: [], drip: { status: true, type: "relative-date", delayInMillis: 1500 } },
        ],
        lessons: ["lesson-1", "lesson-2", "lesson-3"],
      },
    ],
    lessons: [
      { lessonId: "lesson-1", courseId: "course-1", groupId: "group-1", domain, title: "Plain text", type: "text", content: "Line one\nLine two", published: true },
      { lessonId: "lesson-2", courseId: "course-1", groupId: "group-1", domain, title: "Broken file", type: "file", content: 42, published: true },
      { lessonId: "lesson-3", courseId: "course-1", groupId: "group-1", domain, title: "Broken quiz", type: "quiz", content: { questions: "nope" }, published: true },
    ],
    paymentplans: [
      { _id: { $oid: "65a000000000000000000070" }, planId: "internal-plan", domain, name: "Internal", type: "free", entityId: "course-1", entityType: "course", internal: true, userId: "owner-user" },
    ],
    memberships: [
      { _id: { $oid: "65a000000000000000000080" }, membershipId: "membership-1", domain, userId: "learner-user", entityId: "course-1", entityType: "course", status: "active", paymentPlanId: "internal-plan" },
    ],
  };
  return {
    header: { format: "courselit-v0-bundle", version: 1, createdAt: "2026-12-20T00:00:00.000Z", writtenBy: "test", source: { domainId: DOMAIN_ID, name: "salvaged-school" } },
    collections: new Map(Object.entries(collections)),
    summary: {},
  } as Bundle;
}

describe.serial("salvaging damaged v0 records", () => {
  it("moves the school, course and enrolment, and warns about what it changed", async () => {
    const clock = freezeRuntimeClock(new Date("2026-12-20T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock, billingMode: "oss" });
    const db = runtime.db;
    try {
      const report = await importSchoolBundle(db, { bundle: bundle(), clock, mode: "apply", oneSchool: true });
      expect(report.blocking).toEqual([]);
      expect(report.status).toBe("imported");
      expect(report.warnings.map((item) => item.code)).toContain("custom_domain_dropped");
      const steps = new Map(report.steps.map((item) => [item.name, item]));
      for (const name of ["school", "products", "payment_plans", "enrolments"]) {
        expect(steps.get(name)!.rejectionByCode).toEqual({});
      }
      expect(steps.get("school")!.warningByCode).toEqual({ custom_domain_dropped: 1 });
      expect(steps.get("products")!.warningByCode).toEqual({ drip_rounded: 1, lesson_content_dropped: 2 });
      expect(steps.get("enrolments")!.counts).toMatchObject({ enrolments: 1 });

      // No custom domain, and no verification challenge for one.
      const hosts = await db.select({ kind: schema.schoolHosts.kind }).from(schema.schoolHosts);
      expect(hosts.map((host) => host.kind)).toEqual(["subdomain"]);
      expect(report.verificationChallenges).toEqual([]);

      // Rounded up, so the section never unlocks earlier than in v0.
      const sections = await db
        .select({ title: schema.productSections.title, delay: schema.productSections.dripDelaySeconds })
        .from(schema.productSections)
        .orderBy(asc(schema.productSections.position));
      expect(sections).toEqual([
        { title: "Start", delay: null },
        { title: "Later", delay: 2 },
      ]);

      const lessons = await db
        .select({ publicId: schema.lessons.publicId, status: schema.lessons.status, content: schema.lessons.content })
        .from(schema.lessons)
        .orderBy(asc(schema.lessons.publicId));
      expect(lessons.map(({ publicId, status }) => [publicId, status])).toEqual([
        ["lesson-1", "published"],
        ["lesson-2", "draft"],
        ["lesson-3", "draft"],
      ]);
      const text = JSON.stringify(lessons[0]!.content);
      expect(text).toContain("Line one");
      expect(text).toContain("Line two");
    } finally {
      await runtime.close();
    }
  });
});
