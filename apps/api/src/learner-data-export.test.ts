import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import type {
  ContactDataExport,
  ExportContactDataResult,
} from "@courselit/api-contract";
import { and, eq, is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { strFromU8, unzipSync } from "fflate";
import * as schema from "./db/schema/index.js";
import { LEARNER_DATA_COVERAGE } from "./learner-data-coverage.js";
import {
  csvCell,
  EVENTS_PAGE_SIZE,
  exportContactData,
  exportJsonParts,
  type LearnerMailSource,
  MAX_ROWS_PER_SECTION,
  renderLearnerDataArchive,
  toCsv,
} from "./learner-data-export.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { textDoc } from "./test-content.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

type Clock = ReturnType<typeof freezeRuntimeClock>;

const LEARNER_EMAIL = "export-me@example.com";
const LEARNER_NAME = "Exportable Learner";
const OTHER_EMAIL = "someone-else@example.com";
const OTHER_NAME = "Someone Else";
const OWNERS_WORDS = "OWNER-REPLY-TEXT-THAT-IS-NOT-THE-LEARNERS";
const OTHER_WORDS = "OTHER-LEARNER-COMMENT-TEXT";
const SCHOOL_B_WORDS = "SCHOOL-B-ONLY-CONTENT";
const SECRET_CODE_BODY = "Your sign-in code is 482913";

let clock: Clock;
let runtime: Runtime;
let world: SeededWorld;
let provider: MemoryPaymentProvider;
let admin: Record<string, string>;
let communityPublicId: string;
let communityInternalId: string;
let productPublicId: string;
let lessonPublicId: string;
let lessonInternalId: string;
let productInternalId: string;
let productPlanId: string;
let communityPlanId: string;

type Learner = {
  email: string;
  name: string;
  headers: Record<string, string>;
  accountId: string;
  publicId: string;
};

let learner: Learner;
let other: Learner;
let ownerAccountId: string;
let postId: string;
let learnerSessionDigest: string;

function cookieFrom(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

async function signUp(
  schoolPublicId: string,
  schoolId: string,
  email: string,
  name: string,
) {
  const response = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: { "x-school-id": schoolPublicId },
    body: { schoolId: schoolPublicId, email, password: "learner-password-1", name },
  });
  expect(response.status).toBe(201);
  const [account] = await runtime.db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, schoolId),
        eq(schema.schoolAccounts.email, email),
      ),
    );
  return {
    email,
    name,
    headers: { cookie: cookieFrom(response), "x-school-id": schoolPublicId },
    accountId: account!.id,
    publicId: account!.publicId,
  } satisfies Learner;
}

async function webhook(id: string, data: Record<string, unknown>) {
  const response = await dispatch(runtime, {
    method: "POST",
    path: "/v1/storefront/webhooks/stripe",
    headers: { "stripe-event-id": id },
    rawBody: JSON.stringify({ type: "payment.succeeded", data }),
  });
  expect(response.status).toBe(200);
}

async function exportOf(
  contactId: string,
  headers: Record<string, string> = admin,
  format: "json" | "zip" = "json",
) {
  return dispatch(runtime, {
    method: "POST",
    path: `/v1/contacts/${contactId}/data-export`,
    headers,
    body: { format },
  });
}

async function exportJson(contactId: string, headers: Record<string, string> = admin) {
  const response = await exportOf(contactId, headers);
  expect(response.status).toBe(200);
  const result = response.body as ExportContactDataResult;
  expect(result.format).toBe("json");
  return result.data as ContactDataExport;
}

const textOf = (value: unknown) => JSON.stringify(value);

beforeAll(async () => {
  process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
  process.env.INTEGRATIONS_ENCRYPTION_KEY =
    "test-secret-that-is-at-least-thirty-two-characters";
  clock = freezeRuntimeClock(new Date("2026-04-10T00:00:00.000Z"));
  provider = new MemoryPaymentProvider();
  runtime = await createPgliteRuntime({ clock, paymentProvider: provider });
  world = await seedWorld(runtime, clock);
  admin = { cookie: world.owner.sessionCookie, "x-school-id": world.schoolA.publicId };

  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community!.id));
  communityPublicId = community!.publicId;
  communityInternalId = community!.id;
  const communityPlan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/communities/${communityPublicId}/plans`,
    headers: admin,
    body: {
      name: "Monthly access",
      kind: "subscription",
      type: "subscription",
      subscriptionMonthlyAmount: 10,
      amountMinor: 1000,
      billingInterval: "month",
      providerProductId: "community-monthly",
    },
  });
  expect(communityPlan.status).toBe(201);
  communityPlanId = (communityPlan.body as { id: string }).id;

  const product = await dispatch(runtime, {
    method: "POST",
    path: "/v1/products",
    headers: admin,
    body: { title: "Exported course", description: "commerce" },
  });
  productPublicId = (product.body as { id: string }).id;
  await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productPublicId}/plans`,
    headers: admin,
    body: { name: "Publication access", kind: "free", amountMinor: 0 },
  });
  const removePlaceholder = await ensureLiveLesson(runtime, productPublicId);
  await dispatch(runtime, {
    method: "PATCH",
    path: `/v1/products/${productPublicId}`,
    headers: admin,
    body: { status: "published", certificate: true },
  });
  await removePlaceholder();
  const lesson = await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productPublicId}/lessons`,
    headers: admin,
    body: { title: "First lesson", content: textDoc("Start here") },
  });
  lessonPublicId = (lesson.body as { id: string }).id;
  await dispatch(runtime, {
    method: "PATCH",
    path: `/v1/lessons/${lessonPublicId}`,
    headers: admin,
    body: { status: "published" },
  });
  const plan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productPublicId}/plans`,
    headers: admin,
    body: {
      name: "Paid access",
      kind: "one_time",
      amountMinor: 2500,
      providerProductId: "pdt_paid_course",
    },
  });
  expect(plan.status).toBe(201);
  productPlanId = (plan.body as { id: string }).id;
  const [productRow] = await runtime.db
    .select()
    .from(schema.products)
    .where(eq(schema.products.publicId, productPublicId));
  productInternalId = productRow!.id;
  const [lessonRow] = await runtime.db
    .select()
    .from(schema.lessons)
    .where(eq(schema.lessons.publicId, lessonPublicId));
  lessonInternalId = lessonRow!.id;
  const [owner] = await runtime.db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, world.schoolA.id),
        eq(schema.schoolAccounts.userId, world.owner.id),
      ),
    );
  ownerAccountId = owner!.id;

  // The learner buys the course and joins the community.
  learner = await signUp(
    world.schoolA.publicId,
    world.schoolA.id,
    LEARNER_EMAIL,
    LEARNER_NAME,
  );
  other = await signUp(
    world.schoolA.publicId,
    world.schoolA.id,
    OTHER_EMAIL,
    OTHER_NAME,
  );
  const productCheckout = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/checkout",
    headers: { ...learner.headers, "idempotency-key": "product-1" },
    body: { planId: productPlanId, returnUrl: "http://localhost:3000/done" },
  });
  expect(productCheckout.status).toBe(201);
  await webhook("evt-product-1", {
    payment_id: "pay_product_1",
    amount: 2500,
    currency: "USD",
    customer: { email: LEARNER_EMAIL, name: LEARNER_NAME },
    metadata: { courselit_checkout_id: (productCheckout.body as { id: string }).id },
  });
  const communityCheckout = await dispatch(runtime, {
    method: "POST",
    path: `/v1/learner/communities/${communityPublicId}/checkout`,
    headers: { ...learner.headers, "idempotency-key": "community-1" },
    body: { planId: communityPlanId },
  });
  expect(communityCheckout.status).toBe(201);
  await webhook("evt-community-1", {
    payment_id: "pay_community_1",
    subscription_id: "sub_community_1",
    amount: 1000,
    currency: "USD",
    customer: { email: LEARNER_EMAIL, name: LEARNER_NAME },
    metadata: {
      courselit_community_checkout_id: (communityCheckout.body as { id: string }).id,
    },
  });
  // A partial refund on the course payment.
  await runtime.db
    .update(schema.storefrontPayments)
    .set({ refundedAmountMinor: 500 })
    .where(eq(schema.storefrontPayments.providerPaymentId, "pay_product_1"));

  // Progress and a certificate.
  const done = await dispatch(runtime, {
    method: "POST",
    path: `/v1/learner/lessons/${lessonPublicId}/complete`,
    headers: learner.headers,
    body: {},
  });
  expect(done.status).toBe(200);
  const [membership] = await runtime.db
    .select()
    .from(schema.learnerMemberships)
    .where(
      and(
        eq(schema.learnerMemberships.schoolAccountId, learner.accountId),
        eq(schema.learnerMemberships.entityType, "product"),
      ),
    );
  const now = clock.now();
  await runtime.db.insert(schema.lessonEvaluations).values({
    id: uuidv7(clock),
    schoolId: world.schoolA.id,
    membershipId: membership!.id,
    schoolAccountId: learner.accountId,
    lessonId: lessonInternalId,
    quizId: "quiz-1",
    pass: true,
    score: 87.5,
    passingGrade: 70,
    answers: { q1: ["q1a"] },
    createdAt: now,
  });
  await runtime.db.insert(schema.scormRuntimeStates).values({
    id: uuidv7(clock),
    schoolId: world.schoolA.id,
    membershipId: membership!.id,
    lessonId: lessonInternalId,
    state: { "cmi.core.lesson_status": "completed" },
    createdAt: now,
    updatedAt: now,
  });
  await runtime.db.insert(schema.downloadLinks).values({
    id: uuidv7(clock),
    schoolId: world.schoolA.id,
    membershipId: membership!.id,
    schoolAccountId: learner.accountId,
    productId: productInternalId,
    tokenDigest: "DOWNLOAD-TOKEN-DIGEST-SECRET",
    expiresAt: new Date(now.getTime() + 3600_000),
    consumed: true,
    createdAt: now,
  });

  // Community content: the learner's post (with replies by others), their comment
  // on someone else's post, a reaction and a report.
  const insertPost = async (authorId: string, title: string, content: string) => {
    const row = {
      id: uuidv7(clock),
      publicId: createPublicId("pst", clock),
      schoolId: world.schoolA.id,
      communityId: communityInternalId,
      schoolAccountId: authorId,
      title,
      content,
      createdAt: now,
      updatedAt: now,
    };
    await runtime.db.insert(schema.communityPosts).values(row);
    return row;
  };
  const insertComment = async (
    post: string,
    authorId: string,
    content: string,
    parent?: string,
  ) => {
    const row = {
      id: uuidv7(clock),
      publicId: createPublicId("cmt", clock),
      schoolId: world.schoolA.id,
      communityId: communityInternalId,
      postId: post,
      parentCommentId: parent ?? null,
      schoolAccountId: authorId,
      content,
      createdAt: now,
      updatedAt: now,
    };
    await runtime.db.insert(schema.communityComments).values(row);
    return row;
  };
  const mine = await insertPost(
    learner.accountId,
    "My question",
    "The learner's own words",
  );
  postId = mine.publicId;
  const ownersReply = await insertComment(mine.id, ownerAccountId, OWNERS_WORDS);
  await insertComment(mine.id, other.accountId, OTHER_WORDS, ownersReply.id);
  const theirPost = await insertPost(
    ownerAccountId,
    "Owner post",
    "Hello from the owner",
  );
  const myComment = await insertComment(
    theirPost.id,
    learner.accountId,
    "The learner's own comment",
  );
  await runtime.db.insert(schema.communityReactions).values({
    id: uuidv7(clock),
    publicId: createPublicId("rea", clock),
    schoolId: world.schoolA.id,
    communityId: communityInternalId,
    entityType: "post",
    entityId: theirPost.id,
    emoji: "like",
    schoolAccountId: learner.accountId,
  });
  await runtime.db.insert(schema.communityReports).values({
    id: uuidv7(clock),
    publicId: createPublicId("rep", clock),
    schoolId: world.schoolA.id,
    communityId: communityInternalId,
    contentType: "comment",
    contentId: myComment.id,
    schoolAccountId: learner.accountId,
    reason: "Reported for a test",
    createdAt: now,
    updatedAt: now,
  });
  await runtime.db.insert(schema.communityPostSubscribers).values({
    id: uuidv7(clock),
    schoolId: world.schoolA.id,
    communityId: communityInternalId,
    postId: theirPost.id,
    schoolAccountId: learner.accountId,
  });
  // The owner's poll: the learner's pick is theirs to export, the other's is not.
  await runtime.db
    .update(schema.communityPosts)
    .set({
      poll: {
        question: "Which day?",
        options: [
          { id: "opt_mon", label: "Monday" },
          { id: "opt_tue", label: "Tuesday" },
        ],
        multipleChoice: false,
        endsAt: null,
        closedAt: null,
      },
    })
    .where(eq(schema.communityPosts.id, theirPost.id));
  for (const [accountId, optionId] of [
    [learner.accountId, "opt_mon"],
    [other.accountId, "opt_tue"],
  ] as const) {
    await runtime.db.insert(schema.communityPollVotes).values({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      postId: theirPost.id,
      optionId,
      schoolAccountId: accountId,
      createdAt: now,
    });
  }
  await runtime.db.insert(schema.communitySavedPosts).values({
    id: uuidv7(clock),
    schoolId: world.schoolA.id,
    schoolAccountId: learner.accountId,
    postId: theirPost.id,
    savedAt: now,
  });
  // A direct conversation: the learner's message is theirs, the other's is not.
  const conversationId = uuidv7(clock);
  const [firstAccount, secondAccount] = [learner.accountId, other.accountId].sort();
  await runtime.db.insert(schema.communityConversations).values({
    id: conversationId,
    publicId: createPublicId("cnv", clock),
    schoolId: world.schoolA.id,
    communityId: communityInternalId,
    firstAccountId: firstAccount!,
    secondAccountId: secondAccount!,
    lastMessageAt: now,
    createdAt: now,
    updatedAt: now,
  });
  for (const [senderAccountId, content] of [
    [learner.accountId, "MY-DIRECT-MESSAGE-TEXT"],
    [other.accountId, `${OTHER_WORDS} in a direct message`],
  ] as const) {
    await runtime.db.insert(schema.communityDirectMessages).values({
      id: uuidv7(clock),
      publicId: createPublicId("dmg", clock),
      schoolId: world.schoolA.id,
      conversationId,
      senderAccountId,
      content,
      createdAt: now,
    });
  }
  await runtime.db.insert(schema.communityMemberBlocks).values({
    id: uuidv7(clock),
    schoolId: world.schoolA.id,
    blockerAccountId: learner.accountId,
    blockedAccountId: other.accountId,
    createdAt: now,
  });
  // Points: an award and its take-back for the learner, one award for someone else.
  const awardId = uuidv7(clock);
  const point = (id: string, accountId: string, points: number, revokesId: string | null) =>
    runtime.db.insert(schema.communityPointEvents).values({
      id,
      schoolId: world.schoolA.id,
      communityId: communityInternalId,
      schoolAccountId: accountId,
      action: "post",
      sourceId: theirPost.id,
      points,
      revokesId,
      day: "2026-03-10",
      createdAt: now,
    });
  await point(awardId, learner.accountId, 5, null);
  await point(uuidv7(clock), learner.accountId, -5, awardId);
  await point(uuidv7(clock), other.accountId, 2, null);
  const challengeId = uuidv7(clock);
  await runtime.db.insert(schema.communityChallenges).values({
    id: challengeId,
    publicId: "chl_export",
    schoolId: world.schoolA.id,
    communityId: communityInternalId,
    title: "Post twice",
    startsAt: now,
    endsAt: new Date(now.getTime() + 86_400_000),
    goal: "posts",
    goalCount: 2,
    createdBy: "owner",
    createdAt: now,
    updatedAt: now,
  });
  await runtime.db.insert(schema.communityChallengeParticipants).values({
    id: uuidv7(clock),
    schoolId: world.schoolA.id,
    challengeId,
    schoolAccountId: learner.accountId,
    joinedAt: now,
    completedAt: now,
  });

  // An upload, a notification with someone else's name in it, preferences.
  await runtime.db.insert(schema.media).values({
    id: uuidv7(clock),
    publicId: createPublicId("med", clock),
    schoolId: world.schoolA.id,
    mediaLitId: "ml-upload-1",
    canonicalUrl: "https://media.test/ml-upload-1",
    fileName: "my-homework.pdf",
    mimeType: "application/pdf",
    byteSize: 12345,
    kind: "document",
    category: "user_uploads",
    createdBySchoolAccountId: learner.accountId,
    createdAt: now,
    updatedAt: now,
  });
  await runtime.db.insert(schema.notifications).values({
    id: uuidv7(clock),
    publicId: createPublicId("ntf", clock),
    schoolId: world.schoolA.id,
    schoolAccountId: learner.accountId,
    type: "community_comment",
    title: `${OTHER_NAME} commented`,
    body: `${OTHER_NAME} wrote ${OTHER_WORDS}`,
    href: "/dashboard",
    createdAt: now,
  });
  await runtime.db.insert(schema.learnerNotificationPreferences).values({
    id: uuidv7(clock),
    schoolId: world.schoolA.id,
    schoolAccountId: learner.accountId,
    type: "community_comment",
    appEnabled: true,
    emailEnabled: false,
    createdAt: now,
    updatedAt: now,
  });
  // Secrets that sit next to the learner's data.
  await runtime.db.insert(schema.schoolLoginCodes).values({
    id: uuidv7(clock),
    schoolId: world.schoolA.id,
    email: LEARNER_EMAIL,
    codeDigest: "LOGIN-CODE-DIGEST-SECRET",
    expiresAt: new Date(now.getTime() + 600_000),
    createdAt: now,
  });
  await runtime.db.insert(schema.integrationOutboxJobs).values({
    id: uuidv7(clock),
    schoolId: world.schoolA.id,
    provider: "system",
    type: "send_system_email",
    payload: {
      to: LEARNER_EMAIL,
      subject: "Your sign-in code",
      text: SECRET_CODE_BODY,
      stream: "transactional",
    },
    status: "done",
    attempts: 1,
    revision: 1,
    nextAttemptAt: now,
    createdAt: now,
    updatedAt: now,
  });
  // The same email at another school, with its own content that must stay out.
  const elsewhere = await signUp(
    world.schoolB.publicId,
    world.schoolB.id,
    LEARNER_EMAIL,
    LEARNER_NAME,
  );
  await runtime.db.insert(schema.media).values({
    id: uuidv7(clock),
    publicId: createPublicId("med", clock),
    schoolId: world.schoolB.id,
    mediaLitId: "ml-upload-b",
    canonicalUrl: "https://media.test/ml-upload-b",
    fileName: `${SCHOOL_B_WORDS}.png`,
    mimeType: "image/png",
    byteSize: 1,
    kind: "image",
    category: "user_uploads",
    createdBySchoolAccountId: elsewhere.accountId,
    createdAt: now,
    updatedAt: now,
  });
  const [learnerAccount] = await runtime.db
    .select()
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.id, learner.accountId));
  await runtime.db.insert(schema.account).values({
    id: uuidv7(clock),
    accountId: "google-subject-1",
    providerId: "google",
    userId: learnerAccount!.userId,
    accessToken: "GOOGLE-ACCESS-TOKEN-SECRET",
    refreshToken: "GOOGLE-REFRESH-TOKEN-SECRET",
    password: "PASSWORD-HASH-SECRET",
    createdAt: now,
    updatedAt: now,
  });
  const [session] = await runtime.db
    .select()
    .from(schema.schoolSessions)
    .where(eq(schema.schoolSessions.schoolAccountId, learner.accountId));
  learnerSessionDigest = session!.tokenDigest;
}, 120_000);

afterAll(async () => {
  await runtime?.close();
});

describe.serial("exporting one learner's data", () => {
  it("holds the profile, access, purchases, progress, community content and uploads", async () => {
    const data = await exportJson(learner.publicId);
    expect(data.schemaVersion).toBe(1);
    expect(data.contactId).toBe(learner.publicId);
    expect(data.profile).toMatchObject({
      contactId: learner.publicId,
      name: LEARNER_NAME,
      email: LEARNER_EMAIL,
      status: "active",
      registered: true,
    });
    const s = data.sections;
    expect(s.memberships!.map((m) => m.type).sort()).toEqual(["community", "product"]);
    expect(s.orders).toHaveLength(2);
    expect(s.payments!.map((p) => p.amountMinor).sort()).toEqual([1000, 2500]);
    expect(s.invoices).toHaveLength(2);
    expect(s.subscriptions).toHaveLength(1);
    expect(s.subscriptions![0]).toMatchObject({ type: "community", status: "active" });
    expect(s.refunds).toEqual([
      expect.objectContaining({ refundedAmountMinor: 500, fullyRefunded: false }),
    ]);
    expect(s.lessonProgress).toEqual([
      expect.objectContaining({
        lessonTitle: "First lesson",
        productTitle: "Exported course",
        completedAt: expect.any(String),
      }),
    ]);
    expect(s.quizResults).toEqual([
      expect.objectContaining({
        passed: true,
        score: 87.5,
        passingGrade: 70,
        answers: { q1: ["q1a"] },
      }),
    ]);
    // Every attempt here has its answers, so nothing is said to be missing.
    expect(data.notices.map((n) => n.section)).not.toContain("quizResults");
    expect(s.scorm![0]!.state).toEqual({ "cmi.core.lesson_status": "completed" });
    expect(s.certificates).toEqual([
      expect.objectContaining({ productTitle: "Exported course" }),
    ]);
    expect(s.downloads).toEqual([expect.objectContaining({ used: true })]);
    expect(s.communityPosts).toEqual([
      expect.objectContaining({ postId, title: "My question" }),
    ]);
    expect(s.communityComments!.map((c) => c.content)).toContain(
      "The learner's own comment",
    );
    expect(s.communityReactions).toEqual([
      expect.objectContaining({ targetType: "post", emoji: "like" }),
    ]);
    expect(s.communityReports).toEqual([
      expect.objectContaining({ reason: "Reported for a test", targetType: "comment" }),
    ]);
    expect(s.communityPostSubscriptions).toHaveLength(1);
    expect(s.communityPollVotes).toEqual([
      expect.objectContaining({ option: "Monday" }),
    ]);
    expect(s.savedPosts).toEqual([
      expect.objectContaining({ postId: expect.any(String), savedAt: expect.any(String) }),
    ]);
    expect(s.directMessageConversations).toEqual([
      expect.objectContaining({
        conversationId: expect.any(String),
        withMemberId: expect.any(String),
        lastMessageAt: expect.any(String),
      }),
    ]);
    // Only the messages the learner wrote, never the other person's.
    expect(s.directMessages).toEqual([
      expect.objectContaining({ content: "MY-DIRECT-MESSAGE-TEXT", sentAt: expect.any(String) }),
    ]);
    expect(s.memberBlocks).toEqual([
      expect.objectContaining({ memberId: expect.any(String), blockedAt: expect.any(String) }),
    ]);
    expect(s.communityPoints).toEqual([
      expect.objectContaining({ action: "post", points: 5, takenBack: false }),
      expect.objectContaining({ action: "post", points: -5, takenBack: true }),
    ]);
    expect(s.communityChallenges).toEqual([
      expect.objectContaining({
        challengeId: "chl_export",
        title: "Post twice",
        completedAt: expect.any(String),
      }),
    ]);
    expect(s.uploads).toEqual([
      expect.objectContaining({
        fileName: "my-homework.pdf",
        mimeType: "application/pdf",
        byteSize: 12345,
        url: "https://media.test/ml-upload-1",
      }),
    ]);
    expect(s.notifications).toHaveLength(1);
    expect(s.notificationPreferences).toEqual([
      expect.objectContaining({ type: "community_comment", email: false }),
    ]);
    expect(s.loginMethods).toEqual([expect.objectContaining({ method: "google" })]);
    expect(s.activity!.length).toBeGreaterThan(0);
    // Mail sent through CourseLit (receipts and the sign-in code), subjects only.
    expect(s.emails!.map((e) => e.subject)).toEqual(
      expect.arrayContaining([
        "Your sign-in code",
        expect.stringContaining("Your receipt for"),
      ]),
    );
    expect(s.emails!.find((e) => e.subject === "Your sign-in code")).toMatchObject({
      status: "done",
      kind: "transactional",
    });
    // With no mailing service connected the export says so, and still works.
    expect(data.notices.map((n) => n.section)).toContain("marketing");
    expect(data.notices.map((n) => n.section)).toContain("uploads");
  });

  it("holds no secrets", async () => {
    const data = await exportJson(learner.publicId);
    const text = textOf(data);
    for (const secret of [
      learnerSessionDigest,
      "DOWNLOAD-TOKEN-DIGEST-SECRET",
      "LOGIN-CODE-DIGEST-SECRET",
      SECRET_CODE_BODY,
      "482913",
      "learner-password-1",
      "GOOGLE-ACCESS-TOKEN-SECRET",
      "GOOGLE-REFRESH-TOKEN-SECRET",
      "PASSWORD-HASH-SECRET",
      "google-subject-1",
      world.apiKeyA.raw,
    ]) {
      expect(text).not.toContain(secret);
    }
    // No credential-shaped keys either, and no checkout links.
    for (const key of [
      "tokenDigest",
      "codeDigest",
      "passwordHash",
      "accessToken",
      "providerCheckoutUrl",
      "idempotencyKey",
    ]) {
      expect(text).not.toContain(`"${key}"`);
    }
  });

  it("holds nothing that belongs to another person", async () => {
    const data = await exportJson(learner.publicId);
    const text = textOf(data);
    for (const foreign of [
      OWNERS_WORDS,
      OTHER_WORDS,
      OTHER_EMAIL,
      OTHER_NAME,
      "Hello from the owner",
      world.owner.email,
    ]) {
      expect(text).not.toContain(foreign);
    }
    // A reply to someone else's comment keeps only that comment's id.
    for (const comment of data.sections.communityComments!) {
      expect(Object.keys(comment)).not.toContain("parentContent");
    }
  });

  it("never reads another school's data for the same person", async () => {
    const data = await exportJson(learner.publicId);
    expect(textOf(data)).not.toContain(SCHOOL_B_WORDS);
    expect(data.sections.uploads).toHaveLength(1);
    const [accountB] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(
        and(
          eq(schema.schoolAccounts.schoolId, world.schoolB.id),
          eq(schema.schoolAccounts.email, LEARNER_EMAIL),
        ),
      );
    // An admin of school A cannot export school B's learner, by public or internal id.
    for (const id of [accountB!.publicId, accountB!.id]) {
      const response = await exportOf(id);
      expect(response.status).toBe(404);
    }
    // And school B's admin cannot be addressed from school A's admin session.
    const wrongSchool = await exportOf(learner.publicId, {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolB.publicId,
    });
    expect([403, 404]).toContain(wrongSchool.status);
  });

  it("is refused without the export permission, even for someone who can read contacts", async () => {
    const asMember = {
      cookie: world.member.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const readable = await dispatch(runtime, {
      method: "GET",
      path: `/v1/contacts/${learner.publicId}`,
      headers: asMember,
    });
    expect(readable.status).toBe(200);
    const refused = await exportOf(learner.publicId, asMember);
    expect(refused.status).toBe(403);
    const anonymous = await exportOf(learner.publicId, {
      "x-school-id": world.schoolA.publicId,
    });
    expect(anonymous.status).toBe(401);
    // Refusals leave no audit record.
    const events = await runtime.db
      .select()
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.action, "contact.data_exported"));
    expect(events.filter((e) => e.actorId === world.member.id)).toEqual([]);
  });

  it("records who exported whose data, with only the opaque contact id", async () => {
    await runtime.db
      .delete(schema.auditEvents)
      .where(eq(schema.auditEvents.action, "contact.data_exported"));
    const response = await dispatch(runtime, {
      method: "POST",
      path: `/v1/contacts/${learner.publicId}/data-export`,
      headers: { ...admin, "x-request-id": "req_export_audit" },
      body: {},
    });
    expect(response.status).toBe(200);
    const events = await runtime.db
      .select()
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.action, "contact.data_exported"));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      schoolId: world.schoolA.id,
      actorId: world.owner.id,
      resourceType: "contact",
      resourceId: learner.publicId,
      requestId: "req_export_audit",
    });
    expect(learner.publicId).toMatch(/^cnt_/);
    const text = textOf(events);
    expect(text).not.toContain(LEARNER_EMAIL);
    expect(text).not.toContain(LEARNER_NAME);
  });

  it("answers 404 for an unknown contact and for one being deleted", async () => {
    expect((await exportOf("cnt_does_not_exist")).status).toBe(404);
    const doomed = await signUp(
      world.schoolA.publicId,
      world.schoolA.id,
      "doomed@example.com",
      "Doomed Learner",
    );
    await runtime.db
      .update(schema.schoolAccounts)
      .set({ status: "deletion_pending" })
      .where(eq(schema.schoolAccounts.id, doomed.accountId));
    expect((await exportOf(doomed.publicId)).status).toBe(404);
  });

  it("delivers the same data as a zip with data.json and one CSV per list", async () => {
    const jsonExport = await exportJson(learner.publicId);
    const response = await exportOf(learner.publicId, admin, "zip");
    expect(response.status).toBe(200);
    const result = response.body as ExportContactDataResult;
    expect(result.format).toBe("zip");
    expect(result.contentType).toBe("application/zip");
    expect(result.fileName).toMatch(
      new RegExp(`^learner-data-${learner.publicId}-\\d{4}-\\d{2}-\\d{2}\\.zip$`),
    );
    const files = unzipSync(Buffer.from(result.contentBase64!, "base64"));
    expect(Object.keys(files)).toContain("README.txt");
    const fromZip = JSON.parse(strFromU8(files["data.json"]!)) as ContactDataExport;
    expect(fromZip).toEqual(jsonExport);
    const nonEmpty = Object.entries(jsonExport.sections).filter(
      ([, rows]) => rows.length > 0,
    );
    for (const [name, rows] of nonEmpty) {
      const csv = strFromU8(files[`${name}.csv`]!);
      expect(csv.split("\r\n").filter(Boolean)).toHaveLength(rows.length + 1);
    }
    for (const [name, rows] of Object.entries(jsonExport.sections)) {
      if (rows.length === 0) expect(files[`${name}.csv`]).toBeUndefined();
    }
  });

  it("packs a long list whole while other work goes on", async () => {
    const jsonExport = await exportJson(learner.publicId);
    const communityComments = Array.from({ length: 3_000 }, (_, index) => ({
      id: `comment-${index}`,
      body: `Line one, "quoted"\nline two é ${"x".repeat(2_000)}`,
      nested: { empty: [], list: [index], none: null },
    }));
    const data = {
      ...jsonExport,
      sections: { ...jsonExport.sections, communityComments },
    } as unknown as ContactDataExport;
    expect([...exportJsonParts(data)].join("")).toBe(JSON.stringify(data, null, 2));

    let turns = 0;
    const timer = setInterval(() => {
      turns += 1;
    }, 0);
    const files = unzipSync(await renderLearnerDataArchive(data));
    clearInterval(timer);
    expect(turns).toBeGreaterThan(5);
    expect(strFromU8(files["data.json"]!)).toBe(JSON.stringify(data, null, 2));
    expect(strFromU8(files["communityComments.csv"]!)).toBe(toCsv(communityComments));
  });

  it("rejects an unknown format", async () => {
    const response = await dispatch(runtime, {
      method: "POST",
      path: `/v1/contacts/${learner.publicId}/data-export`,
      headers: admin,
      body: { format: "xml" },
    });
    expect(response.status).toBe(400);
  });
});

describe("the mailing service part of an export", () => {
  const ctx = () => ({
    schoolId: world.schoolA.id,
    principalId: world.owner.id,
    requestId: "req_mail",
  });
  const config = { server: "", provisioningApiKey: "" };
  const mail: LearnerMailSource = {
    getContact: async () => ({
      subscribed: true,
      tags: ["vip"],
      customFields: { plan: "gold" },
      createdAt: "2026-01-01T00:00:00.000Z",
    }),
    listDeliveries: async () => [
      {
        sequenceTitle: "Welcome",
        sequenceType: "sequence",
        outcome: "delivered",
        createdAt: "2026-01-02T00:00:00.000Z",
      },
    ],
    listConsent: async () => [
      {
        action: "opt_in",
        channel: "api",
        source: "newsletter_signup",
        wording: "Get our newsletter",
        actorType: "contact",
        ipAddress: "203.0.113.7",
        userAgent: "Mozilla/5.0",
        doubleOptIn: null,
        recordedAt: "2026-01-01T00:00:00.000Z",
        consentedAt: null,
      },
    ],
    listEvents: async (page) =>
      page === 1
        ? {
            items: [
              {
                name: "enrolled",
                properties: { product: "Course" },
                occurredAt: "2026-01-03T00:00:00.000Z",
                source: "api",
              },
            ],
            total: 1,
          }
        : { items: [], total: 1 },
  };

  it("adds subscription status, tags, email history and events", async () => {
    const result = await exportContactData(
      runtime.db,
      ctx(),
      learner.publicId,
      { format: "json" },
      clock,
      { config, mail },
    );
    expect(result.ok).toBe(true);
    if (!result.ok || !result.value.data) throw new Error("no data");
    const data = result.value.data;
    expect(data.profile.marketing).toMatchObject({ subscribed: true, tags: ["vip"] });
    expect(data.profile.consent).toMatchObject({ marketingEmailsSubscribed: true });
    // The mailing service's consent records: how, when and the wording shown.
    const consentRow = {
      action: "opt_in",
      channel: "api",
      source: "newsletter_signup",
      wording: "Get our newsletter",
      madeBy: "learner",
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0",
      doubleOptIn: null,
      recordedAt: "2026-01-01T00:00:00.000Z",
      consentedAt: null,
    };
    expect(data.sections.marketingConsent).toEqual([consentRow]);
    expect((data.profile.consent as { history: unknown }).history).toEqual([
      consentRow,
    ]);
    expect(data.sections.marketingEmails).toEqual([
      {
        email: "Welcome",
        kind: "sequence",
        outcome: "delivered",
        sentAt: "2026-01-02T00:00:00.000Z",
      },
    ]);
    expect(data.sections.marketingEvents).toHaveLength(1);
    expect(data.notices.map((n) => n.section)).not.toContain("marketing");
  });

  it("asks for event pages the mailing service accepts (at most 50)", () => {
    expect(EVENTS_PAGE_SIZE).toBeGreaterThan(0);
    expect(EVENTS_PAGE_SIZE).toBeLessThanOrEqual(50);
  });

  it("says so when the mailing service holds more events than are exported", async () => {
    const endless: LearnerMailSource = {
      ...mail,
      listEvents: async (page) => ({
        items: [
          {
            name: `e${page}`,
            properties: {},
            occurredAt: "2026-01-03T00:00:00.000Z",
            source: "api",
          },
        ],
        total: 100_000,
      }),
    };
    const result = await exportContactData(
      runtime.db,
      ctx(),
      learner.publicId,
      { format: "json" },
      clock,
      { config, mail: endless },
    );
    if (!result.ok || !result.value.data) throw new Error("export failed");
    expect(result.value.data.sections.marketingEvents).toHaveLength(20);
    expect(result.value.data.notices.map((n) => n.section)).toContain(
      "marketingEvents",
    );
  });

  it("still exports, with a notice, when the mailing service fails", async () => {
    const failing: LearnerMailSource = {
      ...mail,
      listDeliveries: async () => {
        throw new Error("sendlit_down");
      },
    };
    const result = await exportContactData(
      runtime.db,
      ctx(),
      learner.publicId,
      { format: "json" },
      clock,
      { config, mail: failing },
    );
    if (!result.ok || !result.value.data) throw new Error("export failed");
    expect(result.value.data.notices.map((n) => n.section)).toContain(
      "marketingEmails",
    );
    expect(result.value.data.sections.memberships).toHaveLength(2);
  });

  it("falls back to the activity log, with a notice, when consent records can't be read", async () => {
    const failing: LearnerMailSource = {
      ...mail,
      listConsent: async () => {
        throw new Error("sendlit_down");
      },
    };
    const result = await exportContactData(
      runtime.db,
      ctx(),
      learner.publicId,
      { format: "json" },
      clock,
      { config, mail: failing },
    );
    if (!result.ok || !result.value.data) throw new Error("export failed");
    expect(result.value.data.notices.map((n) => n.section)).toContain(
      "marketingConsent",
    );
    expect(result.value.data.sections.marketingConsent).toEqual([]);
    expect(
      Array.isArray(
        (result.value.data.profile.consent as { history: unknown }).history,
      ),
    ).toBe(true);
  });
});

describe("CSV rendering", () => {
  it("quotes commas, quotes and line breaks", () => {
    expect(csvCell('say "hi", ok\nnow')).toBe('"say ""hi"", ok\nnow"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(12)).toBe("12");
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
  });

  it("neutralises text a spreadsheet would run as a formula", () => {
    for (const text of ["=SUM(A1)", "+1", "-1+2", "@cmd", "\tx"]) {
      expect(csvCell(text).startsWith("'")).toBe(true);
    }
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell("2026-01-01T00:00:00.000Z")).toBe("2026-01-01T00:00:00.000Z");
  });

  it("writes a header from every key used and one line per row", () => {
    expect(toCsv([{ a: 1 }, { a: 2, b: "x" }])).toBe("a,b\r\n1,\r\n2,x\r\n");
    expect(toCsv([])).toBe("");
  });
});

describe("the list of what an export covers", () => {
  const tables = Object.entries(schema)
    .filter(([, value]) => is(value, PgTable))
    .map(([exportName, value]) => ({
      exportName,
      config: getTableConfig(value as never),
    }));
  const tableNames = new Set(tables.map((t) => t.config.name));
  const byExportName = new Map(tables.map((t) => [t.exportName, t.config.name]));

  /** Tables that hold, or point at, one person: their school account, membership, login or email. */
  const personal = tables.filter(({ config }) => {
    const refersToPerson = config.foreignKeys.some((fk) => {
      const target = getTableConfig(fk.reference().foreignTable as never).name;
      return ["school_accounts", "memberships", "learner_memberships", "user"].includes(
        target,
      );
    });
    const namesPerson = config.columns.some((column) =>
      /email|school_account_id|user_id|actor/.test(column.name),
    );
    return refersToPerson || namesPerson;
  });

  it("names every table that points at a person, in the export or with a reason it is left out", () => {
    const missing = personal
      .map((t) => t.config.name)
      .filter((name) => !(name in LEARNER_DATA_COVERAGE));
    expect(missing).toEqual([]);
  });

  it("covers every table the erasure code touches", () => {
    const source = readFileSync(
      new URL("./learner-erasure.ts", import.meta.url),
      "utf8",
    );
    const touched = new Set<string>();
    for (const match of source.matchAll(/schema\.([A-Za-z0-9_]+)/g)) {
      const name = byExportName.get(match[1]!);
      if (name) touched.add(name);
    }
    for (const match of source.matchAll(/\b(?:UPDATE|FROM|INSERT INTO)\s+([a-z_]+)/g)) {
      if (tableNames.has(match[1]!)) touched.add(match[1]!);
    }
    expect(touched.size).toBeGreaterThan(20);
    const missing = [...touched].filter((name) => !(name in LEARNER_DATA_COVERAGE));
    expect(missing).toEqual([]);
  });

  it("lists only real tables, gives every omission a reason, and points at real export lists", async () => {
    const data = await exportJson(learner.publicId);
    const lists = new Set([...Object.keys(data.sections), "profile"]);
    for (const [table, coverage] of Object.entries(LEARNER_DATA_COVERAGE)) {
      expect(tableNames.has(table) || table === "user").toBe(true);
      if ("excluded" in coverage) {
        expect(coverage.excluded.trim().length).toBeGreaterThan(20);
      } else {
        for (const section of [coverage.section].flat())
          expect(lists.has(section)).toBe(true);
      }
    }
  });

  it("caps each list so one learner cannot exhaust memory", () => {
    expect(MAX_ROWS_PER_SECTION).toBeGreaterThan(1000);
    expect(MAX_ROWS_PER_SECTION).toBeLessThanOrEqual(100_000);
  });
});

describe("the MCP tool for the export", () => {
  it("is a destructive tool that needs confirmation", async () => {
    const { MCP_HIGH_IMPACT_OPERATIONS, mcpOperationRisk } = await import(
      "@courselit/api-contract"
    );
    expect(MCP_HIGH_IMPACT_OPERATIONS.has("exportContactData")).toBe(true);
    expect(mcpOperationRisk("exportContactData", "POST")).toBe("destructive");
  });
});
