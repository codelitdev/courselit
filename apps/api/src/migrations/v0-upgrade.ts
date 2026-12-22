/**
 * Brings a bundle from a 0.74 school that skipped some of 0.74's own data
 * migrations (`apps/web/.migrations` on `main`) up to the shapes the
 * importers read, before any of them runs. Each conversion does in memory
 * what the 0.74 script did to the database, so a school moves the same
 * whether or not its owner ran them. Each one is reported with what it
 * changed; on a school that ran them all, nothing changes.
 *
 * 0.74's scripts that change nothing 0.80 reads aren't repeated: the
 * internal payment plan (19-03-25, 28-08-25; 0.80 gives the team its own
 * access), lesson authors (10-11-25), sign-in settings (13-12-25),
 * notification preferences (17-02-26, 21-06-26), quiz `requiresEnrollment`
 * (28-03-26; a missing one is read as required already), drip emails
 * (13-07-25; 0.80 sends its own unlock email) and per-block paddings
 * (02-06-25; 0.80 styles blocks from the theme).
 */
import type { Bundle } from "@courselit/migration-bundle";

type JsonRecord = Record<string, unknown>;

export type V0UpgradeCode =
  /** 23-08-25: a plan listed on its course or community gets them as its entity. */
  | "plans_linked"
  /** 23-03-25: a course sold before payment plans existed gets one. */
  | "plans_created"
  /** 23-03-25: a learner's purchase becomes their course membership. */
  | "memberships_from_purchases"
  /** 24-03-25: a purchase becomes an invoice, paid when the purchase was. */
  | "invoices_from_purchases"
  /** 10-02-26: a lesson from before lessons could be unpublished is published. */
  | "lessons_published"
  /** 24-02-26: a community without a slug takes its page's. */
  | "community_slugs_from_pages"
  /** 20-06-26: a like becomes a ❤️ reaction. */
  | "reactions_from_likes"
  /** 13-07-25: a plain-text sequence email becomes one text block. */
  | "emails_to_blocks"
  /** 20-03-25: a menu link to `/courses` points at `/products`. */
  | "links_to_products"
  /** 30-03-25: a homepage hero's bare YouTube video ID becomes its link. */
  | "hero_video_links"
  /** 02-06-25: a page's shared newsletter block takes the shared settings. */
  | "newsletter_settings_copied"
  /** 22-02-26: the sample video 0.74 put on new homepages is removed. */
  | "sample_media_removed";

export type V0Upgrade = {
  bundle: Bundle;
  /** What changed, by conversion. Empty for a school that ran them all. */
  counts: Partial<Record<V0UpgradeCode, number>>;
};

/** The media 0.74 put on every new homepage until 22-02-26. */
const SAMPLE_MEDIA_ID = "dM3L-CVOXLGv3XxsnRUd_D3SD-S5hCkuTzTx432L";
const HEART = "❤️";
const YOUTUBE_WATCH = "https://www.youtube.com/watch?v=";
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

const asRecord = (value: unknown): JsonRecord | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : null;
const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const idOf = (value: unknown): string | null => {
  const record = asRecord(value);
  return record && typeof record.$oid === "string" ? record.$oid : text(value);
};
const records = (values: readonly unknown[] | undefined): JsonRecord[] =>
  (values ?? []).map(asRecord).filter((value): value is JsonRecord => value !== null);

/**
 * Returns the bundle with every skipped 0.74 migration applied. The input
 * isn't changed: documents that change are copied.
 */
export function upgradeV0Bundle(input: Bundle): V0Upgrade {
  const collections = new Map<string, unknown[]>();
  for (const [name, documents] of input.collections) {
    collections.set(name, structuredClone(documents) as unknown[]);
  }
  const get = (name: string): JsonRecord[] => records(collections.get(name));
  const counts: V0Upgrade["counts"] = {};
  const note = (code: V0UpgradeCode) => {
    counts[code] = (counts[code] ?? 0) + 1;
  };
  const add = (name: string, document: JsonRecord) => {
    const list = collections.get(name) ?? [];
    list.push(document);
    collections.set(name, list);
  };

  const domain = get("domains")[0] ?? null;
  const domainRef = domain?._id ?? null;
  const courses = get("courses");
  const plans = get("paymentplans");
  const users = get("users");

  // 20-03-25: menu links to /courses point at /products.
  for (const key of ["sharedWidgets", "draftSharedWidgets"]) {
    for (const widget of Object.values(asRecord(domain?.[key]) ?? {})) {
      const links = asRecord(asRecord(widget)?.settings)?.links;
      if (!Array.isArray(links)) continue;
      for (const link of records(links)) {
        if (link.href !== "/courses") continue;
        link.href = "/products";
        link.label = "Products";
        if (key === "sharedWidgets") note("links_to_products");
      }
    }
  }

  // 23-08-25: plans listed on a course or community belong to it.
  const owners: Array<[JsonRecord[], "course" | "community", string]> = [
    [courses, "course", "courseId"],
    [get("communities"), "community", "communityId"],
  ];
  for (const [entities, entityType, idField] of owners) {
    for (const entity of entities) {
      const listed = Array.isArray(entity.paymentPlans) ? entity.paymentPlans.map(text) : [];
      const entityId = text(entity[idField]);
      if (!entityId) continue;
      for (const plan of plans) {
        if (text(plan.entityId) || !listed.includes(text(plan.planId))) continue;
        plan.entityId = entityId;
        plan.entityType = entityType;
        note("plans_linked");
      }
    }
  }

  // 23-03-25: before memberships, a learner's access was their purchase.
  // A school is from then when it has neither course memberships nor
  // course plans; then each course gets a plan and each purchase a membership.
  const memberships = get("memberships");
  const courseOf = new Map(courses.map((course) => [text(course.courseId), course]));
  const isCourse = (course: JsonRecord | undefined) =>
    !!course && course.isBlog !== true && course.type !== "blog";
  const skippedMemberships =
    !memberships.some((membership) => membership.entityType === "course") &&
    !plans.some((plan) => plan.entityType === "course");
  if (skippedMemberships) {
    const planFor = new Map<string, JsonRecord>();
    const ensurePlan = (course: JsonRecord): JsonRecord | null => {
      const courseId = text(course.courseId);
      if (!courseId) return null;
      const known = planFor.get(courseId);
      if (known) return known;
      const paid = course.costType === "paid";
      const type = paid ? "onetime" : "free";
      let plan = plans.find(
        (item) => item.entityId === courseId && item.type === type && item.archived !== true,
      );
      if (!plan) {
        plan = {
          domain: domainRef,
          planId: `v0-upgrade-plan-${courseId}`,
          name: paid ? "Paid" : "Free",
          type,
          ...(paid && typeof course.cost === "number" ? { oneTimeAmount: course.cost } : {}),
          entityId: courseId,
          entityType: "course",
          userId: course.creatorId,
          archived: false,
          internal: false,
          createdAt: course.createdAt,
          updatedAt: course.updatedAt,
        };
        plans.push(plan);
        add("paymentplans", plan);
        note("plans_created");
      }
      if (!text(course.defaultPaymentPlan)) course.defaultPaymentPlan = plan.planId;
      planFor.set(courseId, plan);
      return plan;
    };
    for (const course of courses) {
      const customers = Array.isArray(course.customers) ? course.customers : [];
      if (isCourse(course) && (course.published === true || customers.length > 0)) ensurePlan(course);
    }
    for (const user of users) {
      const userId = text(user.userId);
      if (!userId || !Array.isArray(user.purchases)) continue;
      for (const purchase of records(user.purchases)) {
        const course = courseOf.get(text(purchase.courseId));
        if (!course || !isCourse(course)) continue;
        const plan = ensurePlan(course);
        const membershipId = `v0-upgrade-membership-${userId}-${text(course.courseId)}`;
        if (memberships.some((item) => item.membershipId === membershipId)) continue;
        const membership: JsonRecord = {
          domain: domainRef,
          membershipId,
          sessionId: membershipId,
          userId,
          entityId: course.courseId,
          entityType: "course",
          paymentPlanId: plan?.planId,
          status: "active",
          createdAt: purchase.createdAt ?? user.createdAt,
          updatedAt: purchase.updatedAt ?? purchase.createdAt ?? user.updatedAt,
        };
        memberships.push(membership);
        add("memberships", membership);
        note("memberships_from_purchases");
      }
    }
  }

  // 24-03-25: a purchase becomes an invoice on the learner's course
  // membership. 0.74's script left every one pending; the purchase's own
  // status says whether money was taken.
  const invoiceIds = new Set(get("invoices").map((invoice) => text(invoice.invoiceId)));
  const left: unknown[] = [];
  for (const raw of collections.get("purchases") ?? []) {
    const purchase = asRecord(raw);
    const orderId = text(purchase?.orderId);
    const membership = purchase
      ? memberships.find(
          (item) =>
            item.entityType === "course" &&
            item.userId === purchase.purchasedBy &&
            item.entityId === purchase.courseId,
        )
      : undefined;
    // One 0.74 already made an invoice of is that invoice.
    if (orderId && invoiceIds.has(orderId)) continue;
    if (!purchase || !orderId || !membership) {
      left.push(raw);
      continue;
    }
    invoiceIds.add(orderId);
    const paymentId = text(purchase.paymentId);
    add("invoices", {
      domain: purchase.domain ?? domainRef,
      invoiceId: orderId,
      membershipId: membership.membershipId,
      membershipSessionId: membership.sessionId,
      amount: purchase.amount,
      currencyISOCode: purchase.currencyISOCode,
      paymentProcessor: purchase.paymentMethod,
      ...(paymentId ? { paymentProcessorEntityId: paymentId, paymentProcessorTransactionId: paymentId } : {}),
      status:
        purchase.status === "success" ? "paid" : purchase.status === "failed" ? "failed" : "pending",
      createdAt: purchase.purchasedOn,
      updatedAt: purchase.purchasedOn,
    });
    note("invoices_from_purchases");
  }
  if (collections.has("purchases")) {
    if (left.length) collections.set("purchases", left);
    else collections.delete("purchases");
  }

  // 30-03-25: a homepage hero's YouTube link was once just the video ID.
  // 02-06-25: a newsletter block shared across pages kept its settings on
  // the school. 22-02-26: the sample video on new homepages goes.
  const shared = (key: string) =>
    asRecord(asRecord(asRecord(domain?.[key])?.["newsletter-signup"])?.settings);
  for (const page of get("pages")) {
    for (const key of ["layout", "draftLayout"] as const) {
      if (!Array.isArray(page[key])) continue;
      const draft = key === "draftLayout";
      const pageId = text(page.pageId);
      page[key] = (page[key] as unknown[]).filter((raw) => {
        const widget = asRecord(raw);
        if (!widget) return true;
        const settings = asRecord(widget.settings);
        if (widget.name === "media" && asRecord(settings?.media)?.mediaId === SAMPLE_MEDIA_ID) {
          if (!draft) note("sample_media_removed");
          return false;
        }
        if (pageId === "homepage" && widget.name === "hero" && settings) {
          const link = text(settings.youtubeLink);
          if (link && YOUTUBE_ID.test(link)) {
            settings.youtubeLink = `${YOUTUBE_WATCH}${link}`;
            if (!draft) note("hero_video_links");
          }
        }
        if (widget.name === "newsletter-signup" && widget.shared === true) {
          const settingsFrom = shared(draft ? "draftSharedWidgets" : "sharedWidgets");
          if (settingsFrom) {
            widget.settings = structuredClone(settingsFrom);
            widget.shared = false;
            if (!draft) note("newsletter_settings_copied");
          }
        }
        return true;
      });
    }
  }

  // 13-07-25: sequence emails were plain text before the email editor.
  for (const sequence of get("sequences")) {
    if (!Array.isArray(sequence.emails)) continue;
    for (const email of records(sequence.emails)) {
      if (typeof email.content !== "string") continue;
      email.content = {
        content: [{ blockType: "text", settings: { content: email.content } }],
        meta: { previewText: typeof email.previewText === "string" ? email.previewText : "" },
      };
      note("emails_to_blocks");
    }
  }

  // 10-02-26: lessons from before publishing existed were all visible.
  for (const lesson of get("lessons")) {
    if (lesson.published !== undefined) continue;
    lesson.published = true;
    note("lessons_published");
  }

  // 24-02-26: a community's slug was its page's ID.
  for (const community of get("communities")) {
    if (text(community.slug) || !text(community.pageId)) continue;
    community.slug = community.pageId;
    note("community_slugs_from_pages");
  }

  // 20-06-26: likes on posts, comments and replies became ❤️ reactions.
  const reactions = get("communityreactions");
  const reacted = new Set(
    reactions.map((item) => `${item.entityType}:${item.entityId}:${item.userId}:${item.emoji}`),
  );
  const like = (
    liked: JsonRecord,
    entityType: "post" | "comment" | "reply",
    ids: { communityId: unknown; postId: unknown; commentId?: unknown; entityId: unknown },
  ) => {
    const likes = Array.isArray(liked.likes) ? liked.likes : [];
    delete liked.likes;
    const entityId = text(ids.entityId);
    if (!entityId) return;
    for (const userId of new Set(likes.map(text))) {
      if (!userId || reacted.has(`${entityType}:${entityId}:${userId}:${HEART}`)) continue;
      reacted.add(`${entityType}:${entityId}:${userId}:${HEART}`);
      const reactionId = `v0-upgrade-like-${entityType}-${entityId}-${userId}`;
      add("communityreactions", {
        domain: domainRef,
        reactionId,
        communityId: ids.communityId,
        entityType,
        entityId,
        postId: ids.postId,
        ...(ids.commentId ? { commentId: ids.commentId } : {}),
        emoji: HEART,
        userId,
      });
      note("reactions_from_likes");
    }
  };
  for (const post of get("communityposts")) {
    if ("likes" in post) like(post, "post", { communityId: post.communityId, postId: post.postId, entityId: post.postId });
  }
  for (const comment of get("communitycomments")) {
    if ("likes" in comment) {
      like(comment, "comment", {
        communityId: comment.communityId,
        postId: comment.postId,
        commentId: comment.commentId,
        entityId: comment.commentId,
      });
    }
    for (const reply of records(Array.isArray(comment.replies) ? comment.replies : [])) {
      if (!("likes" in reply)) continue;
      like(reply, "reply", {
        communityId: comment.communityId,
        postId: comment.postId,
        commentId: comment.commentId,
        entityId: reply.replyId,
      });
    }
  }

  return { bundle: { ...input, collections }, counts };
}
