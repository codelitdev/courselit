import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth.generated.js";
import { learnerMemberships } from "./learner-memberships.js";
import { products } from "./products.js";
import { schoolAccounts, schools } from "./schools.js";

export const MEDIA_CATEGORIES = ["library", "user_uploads"] as const;
export type MediaCategory = (typeof MEDIA_CATEGORIES)[number];

export const media = pgTable(
  "media",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    mediaLitId: text("media_lit_id").notNull(),
    canonicalUrl: text("canonical_url").notNull(),
    thumbnailUrl: text("thumbnail_url"),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    width: integer("width"),
    height: integer("height"),
    kind: text("kind")
      .$type<"image" | "video" | "audio" | "document" | "other">()
      .notNull(),
    category: text("category").$type<MediaCategory>().notNull().default("library"),
    altText: text("alt_text").notNull().default(""),
    caption: text("caption").notNull().default(""),
    accessPolicy: text("access_policy")
      .$type<"public" | "private">()
      .notNull()
      .default("private"),
    status: text("status").$type<"active" | "deleting">().notNull().default("active"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "restrict" }),
    createdBySchoolAccountId: uuid("created_by_school_account_id").references(
      () => schoolAccounts.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    schoolMediaLit: uniqueIndex("media_school_media_lit_uidx").on(
      table.schoolId,
      table.mediaLitId,
    ),
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    createdByAccount: index("media_created_by_account_idx").on(table.createdBySchoolAccountId),
  }),
);

export const mediaReferences = pgTable(
  "media_references",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => media.id, { onDelete: "cascade" }),
    resourceType: text("resource_type").notNull(),
    resourceInternalId: text("resource_internal_id").notNull(),
    resourcePublicId: text("resource_public_id").notNull(),
    parentResourceInternalId: text("parent_resource_internal_id"),
    parentResourcePublicId: text("parent_resource_public_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    resourceMedia: uniqueIndex("media_references_resource_media_uidx").on(
      table.schoolId,
      table.resourceType,
      table.resourceInternalId,
      table.mediaId,
    ),
  }),
);

export const productSections = pgTable(
  "product_sections",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    position: integer("position").notNull().default(1),
    dripEnabled: boolean("drip_enabled").notNull().default(false),
    dripType: text("drip_type").$type<"relative-date" | "exact-date">(),
    dripDelaySeconds: integer("drip_delay_seconds"),
    dripAt: timestamp("drip_at", { withTimezone: true }),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    productPosition: uniqueIndex("product_sections_product_position_uidx").on(
      table.productId,
      table.position,
    ),
  }),
);

export const lessons = pgTable(
  "lessons",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    sectionId: uuid("section_id").references(() => productSections.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    type: text("type").$type<"page" | "scorm" | "file">().notNull().default("page"),
    /** What learners read: the published page, or a SCORM lesson's package details. */
    content: jsonb("content").$type<Record<string, unknown>>().notNull().default({}),
    /**
     * A page's unpublished edits. Author writes land here; publishing copies
     * them to `content` and clears this. Null when there is nothing pending,
     * and always null for SCORM and file lessons.
     */
    draftContent: jsonb("draft_content").$type<Record<string, unknown>>(),
    /**
     * Increases with every change to the content authors edit (the draft, or
     * the published content without one); writes must name the one they are
     * based on.
     */
    contentVersion: integer("content_version").notNull().default(1),
    /** When `content` was last replaced: on create and on each content publish. */
    contentPublishedAt: timestamp("content_published_at", { withTimezone: true }),
    requiresEnrollment: boolean("requires_enrollment").notNull().default(true),
    status: text("status").$type<"draft" | "published">().notNull().default("draft"),
    position: integer("position").notNull().default(1),
    dripDelaySeconds: integer("drip_delay_seconds"),
    dripAt: timestamp("drip_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    productPosition: uniqueIndex("lessons_product_position_uidx").on(
      table.productId,
      table.position,
    ),
  }),
);

export const downloadLinks = pgTable(
  "download_links",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    membershipId: uuid("membership_id").notNull(),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    tokenDigest: text("token_digest").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumed: boolean("consumed").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    // Account first, so deleting an account (and its cascades) can use it;
    // the school stays in it for index-only reads.
    activeLookup: index("download_links_active_lookup_idx").on(
      table.schoolAccountId,
      table.schoolId,
      table.productId,
      table.expiresAt,
    ),
  }),
);

export const lessonProgress = pgTable(
  "lesson_progress",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    membershipId: uuid("membership_id").notNull(),
    lessonId: uuid("lesson_id")
      .notNull()
      .references(() => lessons.id, { onDelete: "cascade" }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    membershipLesson: uniqueIndex("lesson_progress_membership_lesson_uidx").on(
      table.membershipId,
      table.lessonId,
    ),
  }),
);

export const scormRuntimeStates = pgTable(
  "scorm_runtime_states",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    membershipId: uuid("membership_id").notNull(),
    lessonId: uuid("lesson_id")
      .notNull()
      .references(() => lessons.id, { onDelete: "cascade" }),
    state: jsonb("state").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    membershipLesson: uniqueIndex("scorm_runtime_states_membership_lesson_uidx").on(
      table.membershipId,
      table.lessonId,
    ),
  }),
);

export const lessonEvaluations = pgTable(
  "lesson_evaluations",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    membershipId: uuid("membership_id").notNull(),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    lessonId: uuid("lesson_id")
      .notNull()
      .references(() => lessons.id, { onDelete: "cascade" }),
    /** The quiz the attempt answered; a new quiz ID starts with no attempts. */
    quizId: text("quiz_id").notNull(),
    pass: boolean("pass").notNull(),
    score: real("score"),
    /** The pass mark at the time of the attempt; null when there was none. */
    passingGrade: real("passing_grade"),
    /**
     * The options the learner chose, by question ID, so the quiz shows them
     * again on reload. Null for attempts saved before answers were kept.
     */
    answers: jsonb("answers").$type<Record<string, string[]>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    membershipLesson: index("lesson_evaluations_membership_lesson_idx").on(
      table.membershipId,
      table.lessonId,
    ),
    schoolLesson: index("lesson_evaluations_school_lesson_idx").on(
      table.schoolId,
      table.lessonId,
    ),
    // Leads with the account so deleting one (GDPR erasure, its cascades) uses it.
    account: index("lesson_evaluations_account_idx").on(table.schoolAccountId),
  }),
);

export const certificateTemplates = pgTable(
  "certificate_templates",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    productId: uuid("product_id").references(() => products.id, {
      onDelete: "cascade",
    }),
    name: text("name").notNull(),
    template: text("template").notNull().default("{}"),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    schoolName: uniqueIndex("certificate_templates_school_name_uidx").on(
      table.schoolId,
      table.name,
    ),
    schoolProduct: uniqueIndex("certificate_templates_school_product_uidx")
      .on(table.schoolId, table.productId)
      .where(sql`${table.productId} IS NOT NULL`),
  }),
);

export const certificates = pgTable(
  "certificates",
  {
    id: uuid("id").primaryKey(),
    publicId: text("public_id").notNull().unique(),
    verificationId: text("verification_id").notNull().unique(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    schoolAccountId: uuid("school_account_id")
      .notNull()
      .references(() => schoolAccounts.id, { onDelete: "cascade" }),
    templateId: uuid("template_id").references(() => certificateTemplates.id, {
      onDelete: "set null",
    }),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => ({
    schoolAccountProduct: uniqueIndex("certificates_school_account_product_uidx").on(
      table.schoolAccountId,
      table.productId,
    ),
  }),
);

export const previewGrants = pgTable("preview_grants", {
  id: uuid("id").primaryKey(),
  tokenDigest: text("token_digest").notNull().unique(),
  schoolId: uuid("school_id")
    .notNull()
    .references(() => schools.id, { onDelete: "cascade" }),
  productId: uuid("product_id")
    .notNull()
    .references(() => products.id, { onDelete: "cascade" }),
  issuedBy: text("issued_by")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

/** The email sent to a learner when a dripped section unlocks for them. The
 * admin keeps the editable `content` and the `html` rendered from it, which
 * is what learners receive. */
export const sectionDripEmails = pgTable("section_drip_emails", {
  sectionId: uuid("section_id")
    .primaryKey()
    .references(() => productSections.id, { onDelete: "cascade" }),
  schoolId: uuid("school_id")
    .notNull()
    .references(() => schools.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  subject: text("subject").notNull().default(""),
  content: jsonb("content").$type<Record<string, unknown> | null>(),
  html: text("html"),
  /** Only unlocks at or after this time are emailed, so turning the email on
   * doesn't send it to everyone who unlocked the section earlier. */
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

/** One row per learner membership and section whose drip email was sent. */
export const sectionDripEmailDeliveries = pgTable(
  "section_drip_email_deliveries",
  {
    id: uuid("id").primaryKey(),
    schoolId: uuid("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    sectionId: uuid("section_id")
      .notNull()
      .references(() => productSections.id, { onDelete: "cascade" }),
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => learnerMemberships.id, { onDelete: "cascade" }),
    unlockedAt: timestamp("unlocked_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    sectionMembership: uniqueIndex("section_drip_email_deliveries_uidx").on(
      table.sectionId,
      table.membershipId,
    ),
    // Deleting a learner membership cascades by it.
    membership: index("section_drip_email_deliveries_membership_idx").on(table.membershipId),
  }),
);
