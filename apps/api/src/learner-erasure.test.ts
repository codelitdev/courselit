import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { processNextIntegrationJob, type SendLitOperations } from "./integration-provisioning.js";
import {
  commentsToKeep,
  deleteAuthUserIfUnused,
  ERASED_ACTOR,
  ERASED_COMMENT_BODY,
  ERASED_POST_BODY,
  ERASED_POST_TITLE,
} from "./learner-erasure.js";
import type { MediaLitClient } from "./media.js";
import { MemoryMediaLitClient } from "./media.js";
import { processPlatformJobs } from "./sso-jobs.js";
import { schoolRevenueEvents } from "./revenue.js";
import { createPgliteRuntime, freezeRuntimeClock, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";
import { ensureLiveLesson } from "./test-live-lesson.js";

type Clock = ReturnType<typeof freezeRuntimeClock>;

const SENDLIT = { server: "http://sendlit.test", provisioningApiKey: "dummy" };
const ERASED_EMAIL = "erase-me@example.com";
const ERASED_NAME = "Erasable Person";

type Learner = {
  email: string;
  name: string;
  headers: Record<string, string>;
  accountId: string;
  publicId: string;
  userId: string;
};

let clock: Clock;
let runtime: Runtime;
let world: SeededWorld;
let provider: MemoryPaymentProvider;
let adminHeaders: Record<string, string>;
let communityId: string;
let communityInternalId: string;
let productId: string;
let productPlanId: string;
let communityPlanId: string;
let ownerAccountId: string;
let counter = 0;

function cookieFrom(response: { headers?: Record<string, string> }) {
  const value = response.headers?.["Set-Cookie"];
  if (!value) throw new Error("missing_learner_cookie");
  return value.split(";", 1)[0]!;
}

async function signUp(email: string, name: string): Promise<Learner> {
  const response = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/auth/sign-up",
    headers: { "x-school-id": world.schoolA.publicId },
    body: { schoolId: world.schoolA.publicId, email, password: "learner-password-1", name },
  });
  expect(response.status).toBe(201);
  const [account] = await runtime.db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.schoolId, world.schoolA.id),
        eq(schema.schoolAccounts.email, email),
      ),
    );
  return {
    email,
    name,
    headers: { cookie: cookieFrom(response), "x-school-id": world.schoolA.publicId },
    accountId: account!.id,
    publicId: account!.publicId,
    userId: account!.userId,
  };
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

/** A learner who bought the paid product and the paid community. */
async function payingLearner(email: string, name: string): Promise<Learner> {
  const learner = await signUp(email, name);
  const key = ++counter;
  const product = await dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/checkout",
    headers: { ...learner.headers, "idempotency-key": `product-${key}` },
    body: { planId: productPlanId, returnUrl: "http://localhost:3000/done" },
  });
  expect(product.status).toBe(201);
  await webhook(`evt-product-${key}`, {
    payment_id: `pay_product_${key}`,
    amount: 2500,
    currency: "USD",
    customer: { email, name },
    metadata: { courselit_checkout_id: (product.body as { id: string }).id },
  });
  const community = await dispatch(runtime, {
    method: "POST",
    path: `/v1/learner/communities/${communityId}/checkout`,
    headers: { ...learner.headers, "idempotency-key": `community-${key}` },
    body: { planId: communityPlanId },
  });
  expect(community.status).toBe(201);
  await webhook(`evt-community-${key}`, {
    payment_id: `pay_community_${key}`,
    subscription_id: `sub_community_${key}`,
    amount: 1000,
    currency: "USD",
    customer: { email, name },
    metadata: {
      courselit_community_checkout_id: (community.body as { id: string }).id,
    },
  });
  return learner;
}

async function deleteLearner(learner: Learner) {
  const response = await dispatch(runtime, {
    method: "DELETE",
    path: `/v1/contacts/${learner.publicId}`,
    headers: adminHeaders,
  });
  expect(response.status).toBe(200);
}

/** Runs the queued erase job, leaving every other queued job alone. */
async function runEraseJob(
  operations: Partial<SendLitOperations> = { deleteContact: async () => {} },
): Promise<boolean> {
  // The contact syncs the learner's own activity queued would call SendLit.
  await runtime.db
    .update(schema.integrationOutboxJobs)
    .set({ status: "done" })
    .where(
      and(
        eq(schema.integrationOutboxJobs.provider, "sendlit"),
        sql`${schema.integrationOutboxJobs.type} <> 'erase_sendlit_contact'`,
      ),
    );
  return processNextIntegrationJob(
    runtime.db,
    clock,
    runtime.logger,
    operations as SendLitOperations,
    SENDLIT,
  );
}

async function accountRow(accountId: string) {
  const [row] = await runtime.db
    .select()
    .from(schema.schoolAccounts)
    .where(eq(schema.schoolAccounts.id, accountId));
  return row;
}

beforeAll(async () => {
  process.env.AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
  process.env.INTEGRATIONS_ENCRYPTION_KEY =
    "test-secret-that-is-at-least-thirty-two-characters";
  clock = freezeRuntimeClock(new Date("2026-03-10T00:00:00.000Z"));
  provider = new MemoryPaymentProvider();
  runtime = await createPgliteRuntime({ clock, paymentProvider: provider });
  world = await seedWorld(runtime, clock);
  adminHeaders = {
    cookie: world.owner.sessionCookie,
    "x-school-id": world.schoolA.publicId,
  };

  const [community] = await runtime.db
    .select()
    .from(schema.communities)
    .where(eq(schema.communities.schoolId, world.schoolA.id));
  await runtime.db
    .update(schema.communities)
    .set({ enabled: true })
    .where(eq(schema.communities.id, community!.id));
  communityId = community!.publicId;
  communityInternalId = community!.id;
  const communityPlan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/communities/${communityId}/plans`,
    headers: adminHeaders,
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
    headers: adminHeaders,
    body: { title: "Paid course", description: "commerce" },
  });
  productId = (product.body as { id: string }).id;
  await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: adminHeaders,
    body: { name: "Publication access", kind: "free", amountMinor: 0 },
  });
  await ensureLiveLesson(runtime, productId);
  await dispatch(runtime, {
    method: "PATCH",
    path: `/v1/products/${productId}`,
    headers: adminHeaders,
    body: { status: "published" },
  });
  const plan = await dispatch(runtime, {
    method: "POST",
    path: `/v1/products/${productId}/plans`,
    headers: adminHeaders,
    body: {
      name: "Paid access",
      kind: "one_time",
      amountMinor: 2500,
      providerProductId: "pdt_paid_course",
    },
  });
  expect(plan.status).toBe(201);
  productPlanId = (plan.body as { id: string }).id;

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
}, 120_000);

afterAll(async () => {
  await runtime?.close();
});


type PostInput = {
  authorId: string | null;
  title: string;
  content: string;
  gifUrls?: string[];
};

async function insertPost(input: PostInput) {
  const now = clock.now();
  const row = {
    id: uuidv7(clock),
    publicId: createPublicId("pst", clock),
    schoolId: world.schoolA.id,
    communityId: communityInternalId,
    schoolAccountId: input.authorId,
    title: input.title,
    content: input.content,
    gifUrls: input.gifUrls ?? [],
    createdAt: now,
    updatedAt: now,
  };
  await runtime.db.insert(schema.communityPosts).values(row);
  return row;
}

async function insertComment(input: {
  postId: string;
  authorId: string | null;
  content: string;
  parentCommentId?: string;
}) {
  const now = clock.now();
  const row = {
    id: uuidv7(clock),
    publicId: createPublicId("cmt", clock),
    schoolId: world.schoolA.id,
    communityId: communityInternalId,
    postId: input.postId,
    parentCommentId: input.parentCommentId ?? null,
    schoolAccountId: input.authorId,
    content: input.content,
    createdAt: now,
    updatedAt: now,
  };
  await runtime.db.insert(schema.communityComments).values(row);
  return row;
}

async function insertMedia(input: {
  mediaLitId: string;
  fileName: string;
  learnerAccountId?: string;
  adminUserId?: string;
}) {
  const now = clock.now();
  const row = {
    id: uuidv7(clock),
    publicId: createPublicId("med", clock),
    schoolId: world.schoolA.id,
    mediaLitId: input.mediaLitId,
    canonicalUrl: `https://media.test/${input.mediaLitId}`,
    fileName: input.fileName,
    mimeType: "image/png",
    byteSize: 1000,
    kind: "image" as const,
    category: input.learnerAccountId ? ("user_uploads" as const) : ("library" as const),
    createdBy: input.adminUserId ?? null,
    createdBySchoolAccountId: input.learnerAccountId ?? null,
    createdAt: now,
    updatedAt: now,
  };
  await runtime.db.insert(schema.media).values(row);
  return row;
}

/** Every text value in the rows, so a leftover name or email cannot hide. */
function textOf(rows: unknown): string {
  return JSON.stringify(rows).toLowerCase();
}

describe.serial("erasing a learner who has paid", () => {
  it("deletes the account even though payments and invoices reference its checkouts", async () => {
    const learner = await payingLearner(ERASED_EMAIL, ERASED_NAME);
    expect(await runtime.db.select().from(schema.storefrontPayments)).toHaveLength(1);
    expect(await runtime.db.select().from(schema.communityPayments)).toHaveLength(1);

    await deleteLearner(learner);
    expect(await runEraseJob()).toBe(true);

    expect(await accountRow(learner.accountId)).toBeUndefined();
    const [job] = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.type, "erase_sendlit_contact"));
    expect(job?.status).toBe("done");
  }, 60_000);

  it("keeps payments, invoices and subscriptions for tax law, with nobody attached", async () => {
    const email = "tax-keeper@example.com";
    const name = "Tax Keeper";
    const learner = await payingLearner(email, name);
    const overview = async () =>
      (
        await dispatch(runtime, {
          method: "GET",
          path: "/v1/school/overview?range=7d",
          headers: adminHeaders,
        })
      ).body as { sales: { amountMinor: number }; customers: { count: number } };
    const before = await overview();
    const revenueBefore = await schoolRevenueEvents(runtime.db, {
      schoolId: world.schoolA.id,
      currency: "USD",
      from: new Date("2026-01-01T00:00:00.000Z"),
    });
    const counts = async () => ({
      productPayments: (await runtime.db.select().from(schema.storefrontPayments)).length,
      productInvoices: (await runtime.db.select().from(schema.storefrontInvoices)).length,
      productSubscriptions: (await runtime.db.select().from(schema.storefrontSubscriptions))
        .length,
      communityPayments: (await runtime.db.select().from(schema.communityPayments)).length,
      communityInvoices: (await runtime.db.select().from(schema.communityInvoices)).length,
      communitySubscriptions: (await runtime.db.select().from(schema.communitySubscriptions))
        .length,
    });
    const countsBefore = await counts();
    expect(countsBefore.communitySubscriptions).toBeGreaterThan(0);
    const [productCheckout] = await runtime.db
      .select()
      .from(schema.storefrontCheckoutAttempts)
      .where(eq(schema.storefrontCheckoutAttempts.schoolAccountId, learner.accountId));
    const [communityCheckout] = await runtime.db
      .select()
      .from(schema.communityCheckoutAttempts)
      .where(eq(schema.communityCheckoutAttempts.schoolAccountId, learner.accountId));
    // The provider's raw webhook for this learner holds their name and email.
    const storedEvents = await runtime.db.select().from(schema.storefrontWebhookEvents);
    expect(textOf(storedEvents)).toContain(email);

    await deleteLearner(learner);
    expect(await runEraseJob()).toBe(true);

    expect(await counts()).toEqual(countsBefore);
    const attempts = [
      ...(await runtime.db
        .select()
        .from(schema.storefrontCheckoutAttempts)
        .where(eq(schema.storefrontCheckoutAttempts.id, productCheckout!.id))),
      ...(await runtime.db
        .select()
        .from(schema.communityCheckoutAttempts)
        .where(eq(schema.communityCheckoutAttempts.id, communityCheckout!.id))),
    ];
    expect(attempts).toHaveLength(2);
    for (const attempt of attempts) {
      expect(attempt.schoolAccountId).toBeNull();
      expect(attempt.providerCheckoutUrl).toBeNull();
      expect(attempt.status).toBe("paid");
    }
    const kept = textOf([
      await runtime.db.select().from(schema.storefrontPayments),
      await runtime.db.select().from(schema.storefrontInvoices),
      await runtime.db.select().from(schema.storefrontSubscriptions),
      await runtime.db.select().from(schema.communityPayments),
      await runtime.db.select().from(schema.communityInvoices),
      await runtime.db.select().from(schema.communitySubscriptions),
      attempts,
      await runtime.db.select().from(schema.storefrontWebhookEvents),
    ]);
    expect(kept).not.toContain(email);
    expect(kept).not.toContain(name.toLowerCase());

    // The school owner still sees the revenue and the sale.
    expect(await overview()).toEqual(before);
    expect(
      await schoolRevenueEvents(runtime.db, {
        schoolId: world.schoolA.id,
        currency: "USD",
        from: new Date("2026-01-01T00:00:00.000Z"),
      }),
    ).toEqual(revenueBefore);
  }, 60_000);

  it("records a late renewal for an erased learner without giving anyone access", async () => {
    const learner = await payingLearner("late-renewal@example.com", "Late Renewal");
    const [attempt] = await runtime.db
      .select()
      .from(schema.communityCheckoutAttempts)
      .where(eq(schema.communityCheckoutAttempts.schoolAccountId, learner.accountId));
    await deleteLearner(learner);
    await runEraseJob();

    const paymentsBefore = await runtime.db.select().from(schema.communityPayments);
    const membershipsBefore = await runtime.db.select().from(schema.learnerMemberships);
    await webhook("evt-late-renewal", {
      payment_id: "pay_late_renewal",
      subscription_id: "sub_late_renewal",
      amount: 1000,
      currency: "USD",
      metadata: { courselit_community_checkout_id: attempt!.publicId },
    });

    expect(await runtime.db.select().from(schema.communityPayments)).toHaveLength(
      paymentsBefore.length + 1,
    );
    expect(await runtime.db.select().from(schema.learnerMemberships)).toHaveLength(
      membershipsBefore.length,
    );
    const [late] = await runtime.db
      .select()
      .from(schema.communityPayments)
      .where(eq(schema.communityPayments.providerPaymentId, "pay_late_renewal"));
    expect(late?.membershipId).toBeNull();
  }, 60_000);
});

describe.serial("the login record of an erased learner", () => {
  async function userRow(userId: string) {
    const [row] = await runtime.db.select().from(schema.user).where(eq(schema.user.id, userId));
    return row;
  }

  it("deletes the user, its linked accounts and its sign-in records", async () => {
    const learner = await signUp("gone-user@example.com", "Gone User");
    await runtime.db.insert(schema.account).values({
      id: uuidv7(clock),
      accountId: "google-sub-1",
      providerId: "google",
      userId: learner.userId,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    const identifiers = [
      "gone-user@example.com",
      "staff-code-send:gone-user@example.com",
      "staff-code-verify:192.0.2.7:gone-user@example.com",
      "staff-code-send:not-gone-user@example.com",
    ];
    await runtime.db.insert(schema.verification).values(
      identifiers.map((identifier) => ({
        id: uuidv7(clock),
        identifier,
        value: "a-code",
        expiresAt: new Date("2030-01-01T00:00:00.000Z"),
        createdAt: clock.now(),
        updatedAt: clock.now(),
      })),
    );
    await deleteLearner(learner);
    await runEraseJob();

    expect(await accountRow(learner.accountId)).toBeUndefined();
    expect(await userRow(learner.userId)).toBeUndefined();
    expect(
      await runtime.db
        .select()
        .from(schema.account)
        .where(eq(schema.account.userId, learner.userId)),
    ).toHaveLength(0);
    expect(
      await runtime.db
        .select({ identifier: schema.verification.identifier })
        .from(schema.verification)
        .where(inArray(schema.verification.identifier, identifiers)),
    ).toEqual([{ identifier: "staff-code-send:not-gone-user@example.com" }]);
  }, 60_000);

  it("keeps the user while they still have a school account in another school", async () => {
    const learner = await signUp("two-schools@example.com", "Two Schools");
    const now = clock.now();
    await runtime.db.insert(schema.schoolAccounts).values({
      id: uuidv7(clock),
      publicId: createPublicId("cnt", clock),
      schoolId: world.schoolB.id,
      userId: learner.userId,
      email: learner.email,
      displayName: learner.name,
      createdAt: now,
      updatedAt: now,
    });
    await deleteLearner(learner);
    await runEraseJob();

    expect(await accountRow(learner.accountId)).toBeUndefined();
    expect(await userRow(learner.userId)).toBeDefined();
  }, 60_000);

  it("never deletes the user of a team member", async () => {
    const learner = await signUp("team-member@example.com", "Team Member");
    const now = clock.now();
    await runtime.db.insert(schema.memberships).values({
      id: uuidv7(clock),
      publicId: createPublicId("mbr", clock),
      schoolId: world.schoolA.id,
      schoolAccountId: learner.accountId,
      isOwner: false,
      permissions: [],
      createdAt: now,
      updatedAt: now,
    });
    await deleteLearner(learner);
    await runEraseJob();

    expect(await accountRow(learner.accountId)).toBeUndefined();
    expect(await userRow(learner.userId)).toBeDefined();
  }, 60_000);

  it("never deletes the user of a school owner", async () => {
    const [ownerAccount] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.id, ownerAccountId));
    const [ownerMembership] = await runtime.db
      .select()
      .from(schema.memberships)
      .where(eq(schema.memberships.schoolAccountId, ownerAccountId));
    expect(ownerMembership).toBeDefined();
    // Even if a deletion reached the owner's account, their login survives.
    const deleted = await runtime.db.transaction(async (tx) =>
      deleteAuthUserIfUnused(tx as never, {
        userId: ownerAccount!.userId,
        email: ownerAccount!.email,
        wasStaff: true,
      }),
    );
    expect(deleted).toBe(false);
    expect(await userRow(ownerAccount!.userId)).toBeDefined();
  }, 60_000);

  it("leaves a user alone that a school still depends on", async () => {
    const learner = await signUp("former-author@example.com", "Former Author");
    // Content created under the login restricts its deletion.
    const now = clock.now();
    await runtime.db.insert(schema.products).values({
      id: uuidv7(clock),
      publicId: createPublicId("prd", clock),
      schoolId: world.schoolA.id,
      kind: "course",
      slug: "former-author-course",
      title: "Former author's course",
      createdBy: learner.userId,
      createdAt: now,
      updatedAt: now,
    } as never);
    await deleteLearner(learner);
    await runEraseJob();

    // The erasure still completed; only the login stayed, because of the product.
    expect(await accountRow(learner.accountId)).toBeUndefined();
    expect(await userRow(learner.userId)).toBeDefined();
  }, 60_000);
});

describe("which comments of an erased learner stay as a placeholder", () => {
  it("keeps a comment that others replied to, and the comments above it", () => {
    const comments = [
      { id: "mine-top", parentCommentId: null },
      { id: "mine-reply", parentCommentId: "mine-top" },
      { id: "theirs-reply", parentCommentId: "mine-reply" },
      { id: "mine-lonely", parentCommentId: null },
      { id: "mine-with-own-reply", parentCommentId: null },
      { id: "mine-own-reply", parentCommentId: "mine-with-own-reply" },
    ];
    const own = new Set(["mine-top", "mine-reply", "mine-lonely", "mine-with-own-reply", "mine-own-reply"]);
    expect([...commentsToKeep(comments, own)].sort()).toEqual(["mine-reply", "mine-top"]);
  });
});

describe.serial("community content of an erased learner", () => {
  it("deletes their comments and posts, and keeps threads others took part in", async () => {
    const learner = await signUp("poster@example.com", "Poster Person");
    const me = learner.accountId;
    const owner = ownerAccountId;

    // A post only they wrote: it goes, along with their reaction on it.
    const lonely = await insertPost({ authorId: me, title: "Private thoughts", content: "My secret" });
    // A post others replied to: the thread stays, the words do not.
    const discussed = await insertPost({
      authorId: me,
      title: "Poster Person's question",
      content: "Poster Person asks about X",
      gifUrls: ["https://media.giphy.com/media/abc/giphy.gif"],
    });
    const ownersReply = await insertComment({
      postId: discussed.id,
      authorId: owner,
      content: "Here is the answer",
    });
    const myFollowUp = await insertComment({
      postId: discussed.id,
      authorId: me,
      content: "Thanks, my follow-up",
      parentCommentId: ownersReply.id,
    });
    // Someone else's post that they commented on, twice; one has a reply.
    const ownersPost = await insertPost({ authorId: owner, title: "Owner post", content: "Hello all" });
    const myComment = await insertComment({
      postId: ownersPost.id,
      authorId: me,
      content: "A comment someone replied to",
    });
    const replyToMe = await insertComment({
      postId: ownersPost.id,
      authorId: owner,
      content: "Owner replies to the learner",
      parentCommentId: myComment.id,
    });
    const myLonelyComment = await insertComment({
      postId: ownersPost.id,
      authorId: me,
      content: "A comment nobody replied to",
    });
    // Attachments on the posts, reactions and a report about the lonely post.
    const attachment = await insertMedia({
      mediaLitId: "ml-attachment",
      fileName: "post-photo.png",
      learnerAccountId: me,
    });
    await runtime.db.insert(schema.mediaReferences).values({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      mediaId: attachment.id,
      resourceType: "community_content",
      resourceInternalId: discussed.id,
      resourcePublicId: discussed.publicId,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    const reaction = (
      entityType: "post" | "comment",
      entityId: string,
      accountId: string,
      emoji: string,
    ) =>
      runtime.db.insert(schema.communityReactions).values({
        id: uuidv7(clock),
        publicId: createPublicId("rea", clock),
        schoolId: world.schoolA.id,
        communityId: communityInternalId,
        entityType,
        entityId,
        emoji,
        schoolAccountId: accountId,
      });
    await reaction("post", lonely.id, owner, "like");
    await reaction("post", discussed.id, owner, "like");
    await reaction("post", ownersPost.id, me, "like");
    // The learner's poll on their discussed post, and their vote in the owner's poll.
    const poll = (label: string) => ({
      question: `${label}?`,
      options: [
        { id: "opt_a", label: `${label} A` },
        { id: "opt_b", label: `${label} B` },
      ],
      multipleChoice: false,
      endsAt: null,
      closedAt: null,
    });
    await runtime.db
      .update(schema.communityPosts)
      .set({ poll: poll("Learner poll") })
      .where(eq(schema.communityPosts.id, discussed.id));
    await runtime.db
      .update(schema.communityPosts)
      .set({ poll: poll("Owner poll") })
      .where(eq(schema.communityPosts.id, ownersPost.id));
    const pollVote = (postId: string, accountId: string, optionId: string) =>
      runtime.db.insert(schema.communityPollVotes).values({
        id: uuidv7(clock),
        schoolId: world.schoolA.id,
        postId,
        optionId,
        schoolAccountId: accountId,
        createdAt: clock.now(),
      });
    await pollVote(discussed.id, owner, "opt_a");
    await pollVote(ownersPost.id, me, "opt_b");
    await pollVote(ownersPost.id, owner, "opt_a");
    // Saved posts: the learner's own list, and the owner's save of the lonely post.
    const save = (accountId: string, postId: string) =>
      runtime.db.insert(schema.communitySavedPosts).values({
        id: uuidv7(clock),
        schoolId: world.schoolA.id,
        schoolAccountId: accountId,
        postId,
        savedAt: clock.now(),
      });
    await save(me, ownersPost.id);
    await save(owner, lonely.id);
    await save(owner, discussed.id);
    // Points (#993): the learner's own, and the owner's from the learner's
    // reaction and from voting in the learner's poll, which both go.
    const myReactionId = uuidv7(clock);
    await runtime.db.insert(schema.communityReactions).values({
      id: myReactionId,
      publicId: createPublicId("rea", clock),
      schoolId: world.schoolA.id,
      communityId: communityInternalId,
      entityType: "comment",
      entityId: replyToMe.id,
      emoji: "like",
      schoolAccountId: me,
    });
    const point = (
      accountId: string,
      action: "post" | "reaction_received" | "poll_vote",
      sourceId: string,
      points: number,
    ) =>
      runtime.db.insert(schema.communityPointEvents).values({
        id: uuidv7(clock),
        schoolId: world.schoolA.id,
        communityId: communityInternalId,
        schoolAccountId: accountId,
        action,
        sourceId,
        points,
        revokesId: null,
        day: "2026-03-10",
        createdAt: clock.now(),
      });
    await point(me, "post", discussed.id, 5);
    await point(owner, "reaction_received", myReactionId, 1);
    await point(owner, "poll_vote", discussed.id, 1);
    await point(owner, "post", ownersPost.id, 5);
    const [challenge] = await runtime.db
      .insert(schema.communityChallenges)
      .values({
        id: uuidv7(clock),
        publicId: "chl_erasure",
        schoolId: world.schoolA.id,
        communityId: communityInternalId,
        title: "Post twice",
        startsAt: clock.now(),
        endsAt: new Date(clock.now().getTime() + 86_400_000),
        goal: "posts",
        goalCount: 2,
        createdBy: "owner",
        createdAt: clock.now(),
        updatedAt: clock.now(),
      })
      .returning();
    await runtime.db.insert(schema.communityChallengeParticipants).values({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      challengeId: challenge!.id,
      schoolAccountId: me,
      joinedAt: clock.now(),
    });
    await runtime.db.insert(schema.communityReports).values({
      id: uuidv7(clock),
      publicId: createPublicId("rep", clock),
      schoolId: world.schoolA.id,
      communityId: communityInternalId,
      contentType: "post",
      contentId: lonely.id,
      schoolAccountId: owner,
      reason: "spam",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    // A direct conversation with the owner, who reported the learner's message
    // and blocked them.
    const conversationId = uuidv7(clock);
    const [firstAccount, secondAccount] = [me, owner].sort();
    await runtime.db.insert(schema.communityConversations).values({
      id: conversationId,
      publicId: createPublicId("cnv", clock),
      schoolId: world.schoolA.id,
      communityId: communityInternalId,
      firstAccountId: firstAccount!,
      secondAccountId: secondAccount!,
      lastMessageAt: clock.now(),
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    const myMessageId = uuidv7(clock);
    await runtime.db.insert(schema.communityDirectMessages).values([
      {
        id: myMessageId,
        publicId: createPublicId("dmg", clock),
        schoolId: world.schoolA.id,
        conversationId,
        senderAccountId: me,
        content: "My private words",
        createdAt: clock.now(),
      },
      {
        id: uuidv7(clock),
        publicId: createPublicId("dmg", clock),
        schoolId: world.schoolA.id,
        conversationId,
        senderAccountId: owner,
        content: "Owner's reply",
        createdAt: clock.now(),
      },
    ]);
    await runtime.db.insert(schema.communityReports).values({
      id: uuidv7(clock),
      publicId: createPublicId("rep", clock),
      schoolId: world.schoolA.id,
      communityId: communityInternalId,
      contentType: "message",
      contentId: myMessageId,
      schoolAccountId: owner,
      reason: "rude",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    await runtime.db.insert(schema.communityMemberBlocks).values({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      blockerAccountId: owner,
      blockedAccountId: me,
      createdAt: clock.now(),
    });

    await deleteLearner(learner);
    await runEraseJob();

    // The conversation goes with both sides' messages, the report about the
    // learner's message, and the block.
    expect(await runtime.db.select().from(schema.communityConversations)).toHaveLength(0);
    expect(await runtime.db.select().from(schema.communityDirectMessages)).toHaveLength(0);
    expect(
      (await runtime.db.select().from(schema.communityReports)).filter(
        (row) => row.contentType === "message",
      ),
    ).toHaveLength(0);
    expect(await runtime.db.select().from(schema.communityMemberBlocks)).toHaveLength(0);

    const post = async (id: string) =>
      (await runtime.db.select().from(schema.communityPosts).where(eq(schema.communityPosts.id, id)))[0];
    const comment = async (id: string) =>
      (
        await runtime.db
          .select()
          .from(schema.communityComments)
          .where(eq(schema.communityComments.id, id))
      )[0];

    expect(await post(lonely.id)).toBeUndefined();
    const kept = await post(discussed.id);
    expect(kept).toMatchObject({
      title: ERASED_POST_TITLE,
      content: ERASED_POST_BODY,
      gifUrls: [],
      videoUrls: [],
      poll: null,
      schoolAccountId: null,
    });
    // The learner's vote goes, and so do the votes in their own erased poll.
    const votes = await runtime.db.select().from(schema.communityPollVotes);
    expect(votes.map((row) => [row.postId, row.schoolAccountId])).toEqual([
      [ownersPost.id, owner],
    ]);
    expect((await post(ownersPost.id))?.poll?.question).toBe("Owner poll?");
    expect(await comment(ownersReply.id)).toMatchObject({ content: "Here is the answer" });
    // The learner's follow-up had no replies, so it is gone.
    expect(await comment(myFollowUp.id)).toBeUndefined();
    expect(await comment(myLonelyComment.id)).toBeUndefined();
    expect(await comment(myComment.id)).toMatchObject({
      content: ERASED_COMMENT_BODY,
      schoolAccountId: null,
    });
    expect((await comment(myComment.id))?.deletedAt).not.toBeNull();
    expect(await comment(replyToMe.id)).toMatchObject({
      content: "Owner replies to the learner",
    });
    expect(await post(ownersPost.id)).toMatchObject({ content: "Hello all" });

    expect(
      await runtime.db
        .select()
        .from(schema.mediaReferences)
        .where(eq(schema.mediaReferences.mediaId, attachment.id)),
    ).toHaveLength(0);
    const reactions = await runtime.db.select().from(schema.communityReactions);
    expect(reactions.filter((row) => row.entityId === lonely.id)).toHaveLength(0);
    expect(reactions.filter((row) => row.entityId === discussed.id)).toHaveLength(1);
    expect(reactions.filter((row) => row.schoolAccountId === me)).toHaveLength(0);
    const savedRows = await runtime.db.select().from(schema.communitySavedPosts);
    expect(savedRows.filter((row) => row.schoolAccountId === me)).toHaveLength(0);
    // A save of a deleted post goes with it; one of a kept thread stays.
    expect(savedRows.filter((row) => row.postId === lonely.id)).toHaveLength(0);
    expect(savedRows.filter((row) => row.postId === discussed.id)).toHaveLength(1);
    const ledger = await runtime.db.select().from(schema.communityPointEvents);
    expect(ledger.filter((row) => row.schoolAccountId === me)).toHaveLength(0);
    // The owner keeps their own post's points and loses those that came from the learner.
    expect(
      ledger
        .filter((row) => row.schoolAccountId === owner)
        .reduce((sum, row) => sum + row.points, 0),
    ).toBe(5);
    expect(
      await runtime.db
        .select()
        .from(schema.communityChallengeParticipants)
        .where(eq(schema.communityChallengeParticipants.schoolAccountId, me)),
    ).toHaveLength(0);
    expect(
      await runtime.db
        .select()
        .from(schema.communityReports)
        .where(eq(schema.communityReports.contentId, lonely.id)),
    ).toHaveLength(0);
    expect(textOf(await runtime.db.select().from(schema.communityPosts))).not.toContain(
      "poster person",
    );
  }, 60_000);
});

describe.serial("uploads of an erased learner", () => {
  /** A MediaLit stand-in that records deletions and can be made to fail. */
  class RecordingMediaLit extends MemoryMediaLitClient {
    deleted: string[] = [];
    failWith: Error | null = null;
    override async deleteAsset(input: { schoolId: string; mediaLitId: string }) {
      if (this.failWith) throw this.failWith;
      this.deleted.push(input.mediaLitId);
    }
  }

  const drainPlatformJobs = (mediaLit: MediaLitClient) =>
    processPlatformJobs(runtime.db, runtime.billing.billing, clock, runtime.logger, "oss", mediaLit);

  it("deletes the learner's uploads and avatar, and never a school admin's media", async () => {
    const learner = await signUp("uploader@example.com", "Uploader Person");
    const avatar = await insertMedia({
      mediaLitId: "ml-avatar",
      fileName: "me.png",
      learnerAccountId: learner.accountId,
    });
    await insertMedia({
      mediaLitId: "ml-upload",
      fileName: "uploader-passport.png",
      learnerAccountId: learner.accountId,
    });
    const adminMedia = await insertMedia({
      mediaLitId: "ml-admin",
      fileName: "course-cover.png",
      adminUserId: world.owner.id,
    });
    await runtime.db
      .update(schema.schoolAccounts)
      .set({ avatar: { mediaId: avatar.publicId, url: avatar.canonicalUrl } })
      .where(eq(schema.schoolAccounts.id, learner.accountId));
    await runtime.db.insert(schema.mediaUploadReservations).values({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      schoolAccountId: learner.accountId,
      bytes: 1000,
      expiresAt: new Date("2026-03-10T00:10:00.000Z"),
      createdAt: clock.now(),
    });

    await deleteLearner(learner);
    await runEraseJob();

    const remaining = await runtime.db
      .select({ mediaLitId: schema.media.mediaLitId })
      .from(schema.media)
      .where(inArray(schema.media.mediaLitId, ["ml-avatar", "ml-upload", "ml-admin"]));
    expect(remaining).toEqual([{ mediaLitId: "ml-admin" }]);
    expect(adminMedia.id).toBeDefined();
    expect(
      await runtime.db
        .select()
        .from(schema.mediaUploadReservations)
        .where(eq(schema.mediaUploadReservations.schoolAccountId, learner.accountId)),
    ).toHaveLength(0);

    // The files are deleted at MediaLit by a retried job that holds no names.
    const queued = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(eq(schema.integrationOutboxJobs.type, "delete_media_asset"));
    const mine = queued.filter((job) =>
      ["ml-avatar", "ml-upload"].includes((job.payload as { mediaLitId: string }).mediaLitId),
    );
    expect(mine).toHaveLength(2);
    expect(textOf(mine)).not.toContain("passport");
    expect(textOf(mine)).not.toContain("uploader");

    const mediaLit = new RecordingMediaLit();
    mediaLit.failWith = new Error("medialit_request_failed_503");
    await drainPlatformJobs(mediaLit);
    expect(mediaLit.deleted).toEqual([]);
    expect(
      (
        await runtime.db
          .select()
          .from(schema.integrationOutboxJobs)
          .where(eq(schema.integrationOutboxJobs.type, "delete_media_asset"))
      ).filter((job) => job.status === "pending").length,
    ).toBeGreaterThanOrEqual(2);

    mediaLit.failWith = null;
    await runtime.db
      .update(schema.integrationOutboxJobs)
      .set({ nextAttemptAt: new Date("2026-03-09T00:00:00.000Z") })
      .where(eq(schema.integrationOutboxJobs.type, "delete_media_asset"));
    await drainPlatformJobs(mediaLit);
    expect(mediaLit.deleted.sort()).toEqual(expect.arrayContaining(["ml-avatar", "ml-upload"]));
    expect(mediaLit.deleted).not.toContain("ml-admin");
  }, 60_000);

  it("treats a file MediaLit no longer has as deleted", async () => {
    const learner = await signUp("already-gone-file@example.com", "File Gone");
    await insertMedia({
      mediaLitId: "ml-already-gone",
      fileName: "x.png",
      learnerAccountId: learner.accountId,
    });
    await deleteLearner(learner);
    await runEraseJob();
    const mediaLit = new RecordingMediaLit();
    mediaLit.failWith = new Error("medialit_request_failed_404");
    await drainPlatformJobs(mediaLit);
    expect(
      (
        await runtime.db
          .select()
          .from(schema.integrationOutboxJobs)
          .where(eq(schema.integrationOutboxJobs.type, "delete_media_asset"))
      ).filter((job) => (job.payload as { mediaLitId?: string }).mediaLitId === "ml-already-gone")[0]
        ?.status,
    ).toBe("done");
  }, 60_000);
});

describe.serial("other traces of an erased learner", () => {
  it("anonymises activities, scrubs mail and notification records, and drops sign-in leftovers", async () => {
    const email = "traces@example.com";
    const name = "Traces Person";
    const learner = await payingLearner(email, name);
    const now = clock.now();
    const activity = (
      type: string,
      actorId: string,
      entityId: string | null,
      metadata: Record<string, unknown>,
    ) =>
      runtime.db.insert(schema.activities).values({
        id: uuidv7(clock),
        schoolId: world.schoolA.id,
        actorId,
        type: type as never,
        entityId,
        metadata,
        dedupeKey: `seed:${uuidv7(clock)}`,
        createdAt: now,
        updatedAt: now,
      });
    await activity("newsletter_subscribed", learner.publicId, learner.publicId, { email });
    await activity("user_created", ownerAccountId, learner.publicId, { email, source: "admin" });
    await activity("tag_added", ownerAccountId, "tag-1", { note: `welcome ${email}` });
    await activity("purchased", learner.accountId, "prd_x", { amountMinor: 700, currency: "USD" });
    await activity("enrolled", "someone-else", "prd_y", { membershipId: "m1" });

    // Mail and events queued for, or already sent to, the learner.
    const job = (
      type: string,
      provider: string,
      status: string,
      payload: Record<string, unknown>,
    ) =>
      runtime.db.insert(schema.integrationOutboxJobs).values({
        id: uuidv7(clock),
        schoolId: world.schoolA.id,
        provider: provider as never,
        type: type as never,
        payload,
        status: status as never,
        nextAttemptAt: now,
        createdAt: now,
        updatedAt: now,
      });
    await job("send_system_email", "system", "done", {
      to: email,
      subject: "Your receipt",
      html: `<p>Hi ${name}</p>`,
    });
    await job("send_system_email", "system", "pending", {
      to: email,
      subject: "Welcome",
      html: "<p>Welcome</p>",
    });
    await job("track_sendlit_event", "sendlit", "done", {
      schoolAccountId: learner.accountId,
      eventName: "x",
    });
    await job("send_system_email", "system", "pending", {
      to: "someone-else@example.com",
      subject: "Unrelated",
      html: "<p>Unrelated</p>",
    });
    await runtime.db.insert(schema.notifications).values({
      id: uuidv7(clock),
      publicId: createPublicId("ntf", clock),
      schoolId: world.schoolA.id,
      schoolAccountId: ownerAccountId,
      type: "new_sale",
      title: `New sale: Paid course`,
      body: `${name} bought Paid course (Paid access) for $25.00.`,
      createdAt: now,
    });
    // A daily digest item waiting to go out copies the same words.
    await runtime.db.insert(schema.learnerNotificationDigestItems).values({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      schoolAccountId: ownerAccountId,
      notificationId: "ntf_digest_item",
      type: "community_direct_message",
      title: "New message",
      body: `${name} sent you a message.`,
      createdAt: now,
    });
    await runtime.db.insert(schema.schoolLoginCodes).values({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      email,
      codeDigest: "digest",
      expiresAt: new Date("2030-01-01T00:00:00.000Z"),
      createdAt: now,
    });
    await runtime.db.insert(schema.rateLimitEvents).values([
      {
        id: uuidv7(clock),
        schoolId: world.schoolA.id,
        userId: "203.0.113.7",
        scope: "triggered_mail",
        action: "sign_in_code",
        subjectId: email,
        createdAt: now,
      },
      {
        id: uuidv7(clock),
        schoolId: world.schoolA.id,
        userId: learner.accountId,
        scope: "learner_upload",
        action: "authorize",
        subjectId: learner.accountId,
        createdAt: now,
      },
      {
        id: uuidv7(clock),
        schoolId: world.schoolA.id,
        userId: "203.0.113.8",
        scope: "triggered_mail",
        action: "sign_in_code",
        subjectId: "someone-else@example.com",
        createdAt: now,
      },
    ]);
    await runtime.db.insert(schema.invitations).values({
      id: uuidv7(clock),
      publicId: createPublicId("inv", clock),
      schoolId: world.schoolA.id,
      email,
      normalizedEmail: email,
      tokenDigest: "digest",
      expiresAt: new Date("2030-01-01T00:00:00.000Z"),
      createdAt: now,
      updatedAt: now,
    });
    // One they sent while they were on the team.
    await runtime.db.insert(schema.invitations).values({
      id: uuidv7(clock),
      publicId: createPublicId("inv", clock),
      schoolId: world.schoolA.id,
      email: "invited-by-them@example.com",
      normalizedEmail: "invited-by-them@example.com",
      invitedBySchoolAccountId: learner.accountId,
      tokenDigest: "sent-digest",
      expiresAt: new Date("2030-01-01T00:00:00.000Z"),
      createdAt: now,
      updatedAt: now,
    });
    const overviewBefore = (
      await dispatch(runtime, {
        method: "GET",
        path: "/v1/school/overview?range=7d",
        headers: adminHeaders,
      })
    ).body;

    await deleteLearner(learner);
    await runEraseJob();

    const activities = await runtime.db.select().from(schema.activities);
    expect(textOf(activities)).not.toContain(email);
    expect(textOf(activities)).not.toContain(learner.publicId.toLowerCase());
    expect(textOf(activities)).not.toContain(learner.accountId);
    const anonymised = activities.filter((row) => row.actorId === ERASED_ACTOR);
    expect(anonymised.length).toBeGreaterThanOrEqual(3);
    expect(
      anonymised.find(
        (row) => row.type === "purchased" && (row.metadata as { amountMinor?: number }).amountMinor === 700,
      )?.metadata,
    ).toEqual({ amountMinor: 700, currency: "USD" });
    expect(activities.find((row) => row.actorId === "someone-else")?.metadata).toEqual({
      membershipId: "m1",
    });
    // The school's figures count the same people and sales as before.
    expect(
      (
        await dispatch(runtime, {
          method: "GET",
          path: "/v1/school/overview?range=7d",
          headers: adminHeaders,
        })
      ).body,
    ).toEqual(overviewBefore);

    const jobs = await runtime.db.select().from(schema.integrationOutboxJobs);
    expect(textOf(jobs)).not.toContain(email);
    expect(textOf(jobs)).not.toContain(learner.accountId);
    expect(textOf(jobs)).toContain("someone-else@example.com");

    const notifications = await runtime.db.select().from(schema.notifications);
    expect(textOf(notifications)).not.toContain(name.toLowerCase());
    expect(textOf(notifications)).toContain("a learner bought paid course");
    const digestItems = await runtime.db.select().from(schema.learnerNotificationDigestItems);
    expect(textOf(digestItems)).not.toContain(name.toLowerCase());
    expect(textOf(digestItems)).toContain("a learner sent you a message");

    expect(
      await runtime.db
        .select()
        .from(schema.schoolLoginCodes)
        .where(eq(schema.schoolLoginCodes.email, email)),
    ).toHaveLength(0);
    expect(
      await runtime.db
        .select()
        .from(schema.invitations)
        .where(eq(schema.invitations.email, email)),
    ).toHaveLength(0);
    expect(
      await runtime.db
        .select({ status: schema.invitations.status })
        .from(schema.invitations)
        .where(eq(schema.invitations.email, "invited-by-them@example.com")),
    ).toEqual([{ status: "revoked" }]);

    const rateLimits = await runtime.db.select().from(schema.rateLimitEvents);
    expect(textOf(rateLimits)).not.toContain(email);
    expect(textOf(rateLimits)).not.toContain(learner.accountId);
    expect(textOf(rateLimits)).toContain("someone-else@example.com");
  }, 60_000);

  it("rewrites the name only where it stands alone in text people read", async () => {
    const learner = await payingLearner("odd-name@example.com", "schoolAccountId");
    const now = clock.now();
    const seedJob = async (type: string, payload: Record<string, unknown>) => {
      const id = uuidv7(clock);
      await runtime.db.insert(schema.integrationOutboxJobs).values({
        id,
        schoolId: world.schoolA.id,
        provider: type === "send_system_email" ? "system" : "sendlit",
        type: type as never,
        payload,
        status: "done",
        nextAttemptAt: now,
        createdAt: now,
        updatedAt: now,
      });
      return id;
    };
    const syncPayload = { schoolAccountId: "someone-else" };
    const syncId = await seedJob("sync_sendlit_contact", syncPayload);
    const mailId = await seedJob("send_system_email", {
      to: "owner@example.com",
      subject: "schoolAccountId bought a course",
      text: "schoolAccountId bought it. See https://x.test/schoolAccountId/1",
      html: '<p class="schoolAccountId">schoolAccountId bought it. notschoolAccountId</p>',
    });

    await deleteLearner(learner);
    await runEraseJob();

    const payloadOf = async (id: string) =>
      (
        await runtime.db
          .select({ payload: schema.integrationOutboxJobs.payload })
          .from(schema.integrationOutboxJobs)
          .where(eq(schema.integrationOutboxJobs.id, id))
      )[0]?.payload;
    expect(await payloadOf(syncId)).toEqual(syncPayload);
    expect(await payloadOf(mailId)).toEqual({
      to: "owner@example.com",
      subject: "A learner bought a course",
      text: "A learner bought it. See https://x.test/schoolAccountId/1",
      html: '<p class="schoolAccountId">A learner bought it. notschoolAccountId</p>',
    });
  }, 60_000);

  it("leaves no row with the learner's email or name in the database", async () => {
    const email = "nothing-left@example.com";
    const name = "Nothing Left";
    const learner = await payingLearner(email, name);
    await insertPost({ authorId: learner.accountId, title: name, content: `${name} wrote this` });
    await deleteLearner(learner);
    await runEraseJob();

    const tables = (await runtime.db.execute(sql`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    `)) as unknown as { rows: Array<{ table_name: string }> };
    const leaks: string[] = [];
    for (const { table_name } of tables.rows) {
      const found = (await runtime.db.execute(
        sql.raw(
          `SELECT count(*)::int AS n FROM "${table_name}" t
           WHERE lower(t::text) LIKE '%${email}%' OR lower(t::text) LIKE '%${name.toLowerCase()}%'`,
        ),
      )) as unknown as { rows: Array<{ n: number }> };
      if (found.rows[0]!.n > 0) leaks.push(table_name);
    }
    expect(leaks).toEqual([]);
  }, 60_000);
});

describe.serial("an erase job that fails part-way", () => {
  it("changes nothing when it fails, finishes when retried, and is harmless when repeated", async () => {
    const learner = await payingLearner("retry-me@example.com", "Retry Me");
    const post = await insertPost({
      authorId: learner.accountId,
      title: "Retry post",
      content: "Retry content",
    });
    const upload = await insertMedia({
      mediaLitId: "ml-retry",
      fileName: "retry.png",
      learnerAccountId: learner.accountId,
    });
    await deleteLearner(learner);

    // The last step of the erasure fails, after everything before it has run.
    await runtime.db.execute(sql`
      CREATE FUNCTION fail_account_delete() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'simulated_failure'; END; $$ LANGUAGE plpgsql
    `);
    await runtime.db.execute(sql`
      CREATE TRIGGER fail_account_delete BEFORE DELETE ON school_accounts
      FOR EACH ROW EXECUTE FUNCTION fail_account_delete()
    `);
    expect(await runEraseJob()).toBe(true);

    const [failed] = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(
        sql`${schema.integrationOutboxJobs.type} = 'erase_sendlit_contact'
          AND ${schema.integrationOutboxJobs.payload}->>'schoolAccountId' = ${learner.accountId}`,
      );
    expect(failed?.status).toBe("pending");
    expect(failed?.attempts).toBe(1);
    // Nothing the failed run did survived: the account, post, upload and
    // purchase links are exactly as before.
    expect((await accountRow(learner.accountId))?.status).toBe("deletion_pending");
    expect(
      (await runtime.db.select().from(schema.communityPosts).where(eq(schema.communityPosts.id, post.id)))[0]
        ?.content,
    ).toBe("Retry content");
    expect(
      await runtime.db.select().from(schema.media).where(eq(schema.media.id, upload.id)),
    ).toHaveLength(1);
    expect(
      await runtime.db
        .select()
        .from(schema.storefrontCheckoutAttempts)
        .where(eq(schema.storefrontCheckoutAttempts.schoolAccountId, learner.accountId)),
    ).toHaveLength(1);
    expect(
      (
        await runtime.db
          .select()
          .from(schema.integrationOutboxJobs)
          .where(eq(schema.integrationOutboxJobs.type, "delete_media_asset"))
      ).filter((job) => (job.payload as { mediaLitId?: string }).mediaLitId === "ml-retry"),
    ).toHaveLength(0);

    await runtime.db.execute(sql`DROP TRIGGER fail_account_delete ON school_accounts`);
    await runtime.db.execute(sql`DROP FUNCTION fail_account_delete()`);
    await runtime.db
      .update(schema.integrationOutboxJobs)
      .set({ nextAttemptAt: new Date("2026-03-09T00:00:00.000Z") })
      .where(eq(schema.integrationOutboxJobs.id, failed!.id));
    expect(await runEraseJob()).toBe(true);
    expect(await accountRow(learner.accountId)).toBeUndefined();
    expect(
      (await runtime.db.select().from(schema.communityPosts).where(eq(schema.communityPosts.id, post.id)))[0],
    ).toBeUndefined();

    // The same job queued again after the account is gone finishes quietly.
    const now = clock.now();
    const repeatId = uuidv7(clock);
    await runtime.db.insert(schema.integrationOutboxJobs).values({
      id: repeatId,
      schoolId: world.schoolA.id,
      provider: "sendlit",
      type: "erase_sendlit_contact",
      payload: { schoolAccountId: learner.accountId },
      status: "pending",
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    });
    expect(await runEraseJob()).toBe(true);
    const repeats = await runtime.db
      .select()
      .from(schema.integrationOutboxJobs)
      .where(inArray(schema.integrationOutboxJobs.id, [failed!.id, repeatId]));
    expect(repeats.map((job) => job.status)).toEqual(["done", "done"]);
    // A finished erasure holds nothing that says who it was about.
    expect(textOf(repeats)).not.toContain(learner.accountId);
  }, 60_000);

  it("does not touch the learner while SendLit cannot delete the contact", async () => {
    const learner = await payingLearner("sendlit-down@example.com", "Sendlit Down");
    await deleteLearner(learner);
    await runtime.db
      .update(schema.schoolAccounts)
      .set({ sendlitContactId: "contact-1", contactActivatedAt: clock.now() })
      .where(eq(schema.schoolAccounts.id, learner.accountId));
    // A ready integration is what makes the job call SendLit at all.
    const { encryptIntegrationSecret } = await import("./utils/integration-secrets.js");
    await runtime.db.insert(schema.schoolIntegrations).values({
      id: uuidv7(clock),
      schoolId: world.schoolA.id,
      provider: "sendlit",
      server: SENDLIT.server,
      externalId: "ext-erasure-test",
      remoteTeamId: "team-1",
      encryptedTeamKey: encryptIntegrationSecret("sl_live_key"),
      status: "ready",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    await runEraseJob({
      deleteContact: async () => {
        throw new Error("sendlit_down");
      },
    });
    expect((await accountRow(learner.accountId))?.status).toBe("deletion_pending");
    expect(
      await runtime.db
        .select()
        .from(schema.communityCheckoutAttempts)
        .where(eq(schema.communityCheckoutAttempts.schoolAccountId, learner.accountId)),
    ).toHaveLength(1);
    await runtime.db
      .update(schema.integrationOutboxJobs)
      .set({ nextAttemptAt: new Date("2026-03-09T00:00:00.000Z") })
      .where(eq(schema.integrationOutboxJobs.type, "erase_sendlit_contact"));
    const deleted: string[] = [];
    await runEraseJob({ deleteContact: async (_key: string, id: string) => void deleted.push(id) });
    expect(deleted).toEqual(["contact-1"]);
    expect(await accountRow(learner.accountId)).toBeUndefined();
  }, 60_000);
});
