import { describe, expect, it } from "bun:test";
import { createLearnerTranslator, LEARNER_LOCALES } from "@courselit/learner-i18n";
import {
  commentNotificationContent,
  notificationExcerpt,
  spacePostNotificationContent,
} from "./notification-content.js";
import {
  defaultEmailEnabled,
  effectiveEmailEnabled,
  LEARNER_NOTIFICATION_TYPES,
  learnerEmailOffTypes,
  notificationCapLimit,
  notificationEmailPriority,
} from "./notification-email-policy.js";
import {
  signUnsubscribeToken,
  verifyUnsubscribeToken,
} from "./notification-unsubscribe.js";
import { STAFF_NOTIFICATION_TYPES } from "./notifications.js";
import { heldMailNoticeBody } from "./platform-mail-held.js";
import { notificationLine, renderSchoolEmail } from "./school-emails.js";

describe("default notification email", () => {
  it("emails learners about what concerns them, not every post and like", () => {
    const off = LEARNER_NOTIFICATION_TYPES.filter(
      (type) => !defaultEmailEnabled("learner", type),
    );
    expect(off.sort()).toEqual([
      "community_comment_liked",
      "community_post_created",
      "community_post_liked",
      "community_reply_liked",
      "community_thread_activity",
    ]);
    for (const type of [
      "community_mention",
      "community_reply",
      "community_comment",
      "community_direct_message",
      "community_membership_granted",
      "community_membership_rejected",
      "community_challenge_completed",
    ]) {
      expect(defaultEmailEnabled("learner", type)).toBe(true);
    }
  });

  it("emails staff about posts, comments and replies only when they ask", () => {
    const off = STAFF_NOTIFICATION_TYPES.filter(
      (type) => !defaultEmailEnabled("staff", type),
    );
    expect(off.sort()).toEqual([
      "community_comment",
      "community_post_created",
      "community_reply",
    ]);
    // Types outside the settings list, e.g. the held-mail notice, are emailed.
    expect(defaultEmailEnabled("staff", "platform_mail_limit_reached")).toBe(true);
  });

  it("keeps an explicit choice over the default", () => {
    expect(effectiveEmailEnabled("learner", "community_post_created", true)).toBe(true);
    expect(effectiveEmailEnabled("learner", "community_mention", false)).toBe(false);
    expect(effectiveEmailEnabled("learner", "community_post_created", undefined)).toBe(
      false,
    );
    expect(effectiveEmailEnabled("staff", "community_comment", null)).toBe(false);
    expect(effectiveEmailEnabled("staff", "community_comment", true)).toBe(true);
  });

  it("drops digest items whose email is off, explicitly or by default", () => {
    const off = learnerEmailOffTypes([
      { type: "community_reply", emailEnabled: false },
      { type: "community_post_liked", emailEnabled: true },
      { type: "community_mention", emailEnabled: true },
    ]);
    expect([...off].sort()).toEqual([
      "community_comment_liked",
      "community_post_created",
      "community_reply",
      "community_reply_liked",
      "community_thread_activity",
    ]);
  });
});

describe("notification email priority", () => {
  it("treats new posts and likes as broadcast, the rest as direct", () => {
    expect(notificationEmailPriority("community_post_created")).toBe("broadcast");
    expect(notificationEmailPriority("community_reply_liked")).toBe("broadcast");
    expect(notificationEmailPriority("community_mention")).toBe("direct");
    expect(notificationEmailPriority("community_direct_message")).toBe("direct");
    expect(notificationEmailPriority("community_membership_granted")).toBe("direct");
    expect(notificationEmailPriority("community_challenge_completed")).toBe("direct");
    // A comment on my post or a reply to me is direct; one on a post I only
    // follow is thread activity, which is broadcast.
    expect(notificationEmailPriority("community_comment")).toBe("direct");
    expect(notificationEmailPriority("community_reply")).toBe("direct");
    expect(notificationEmailPriority("community_thread_activity")).toBe("broadcast");
  });

  it("gives each priority a growing share of the cap", () => {
    expect(notificationCapLimit(500, "broadcast")).toBe(300);
    expect(notificationCapLimit(500, "direct")).toBe(450);
    expect(notificationCapLimit(500, "digest")).toBe(500);
    expect(notificationCapLimit(5_000, "broadcast")).toBe(3_000);
  });

  it("says in the owners' notice which mail was held and why", () => {
    const throttledOnly = heldMailNoticeBody({
      skipped: 0,
      throttled: 1,
      deferred: 0,
      expired: 0,
    });
    expect(throttledOnly).toStartWith(
      "Your school has used most of today's email limit",
    );
    expect(throttledOnly).toContain("1 email about new posts and likes wasn't sent");
    const both = heldMailNoticeBody({
      skipped: 2,
      throttled: 1590,
      deferred: 0,
      expired: 0,
    });
    expect(both).toStartWith("Your school reached today's email limit");
    expect(both).toContain("1590 emails about new posts and likes weren't sent");
    expect(both).toContain("2 emails about community activity weren't sent");
  });
});

describe("unsubscribe tokens", () => {
  const secret = "test-secret-for-unsubscribe-tokens";
  const schoolId = "11111111-1111-4111-8111-111111111111";
  const otherSchoolId = "22222222-2222-4222-8222-222222222222";
  const schoolAccountId = "01a20241-aa11-7f9b-9b13-22f8a71f81e5";

  it("round-trips the learner and what to unsubscribe from", () => {
    const token = signUnsubscribeToken(
      { schoolId, schoolAccountId, scope: "community_post_created" },
      secret,
    )!;
    expect(token.length).toBeLessThan(120);
    expect(verifyUnsubscribeToken(token, schoolId, secret)).toEqual({
      schoolAccountId,
      scope: "community_post_created",
    });
    const all = signUnsubscribeToken(
      { schoolId, schoolAccountId, scope: "all" },
      secret,
    )!;
    expect(verifyUnsubscribeToken(all, schoolId, secret)?.scope).toBe("all");
  });

  it("refuses a token for another school, a changed token or another secret", () => {
    const token = signUnsubscribeToken(
      { schoolId, schoolAccountId, scope: "community_reply" },
      secret,
    )!;
    expect(verifyUnsubscribeToken(token, otherSchoolId, secret)).toBeNull();
    expect(verifyUnsubscribeToken(token, schoolId, "another-secret")).toBeNull();
    const [version, account, , sig] = token.split(".");
    // Widened to everything: the signature no longer matches.
    expect(
      verifyUnsubscribeToken(`${version}.${account}.all.${sig}`, schoolId, secret),
    ).toBeNull();
    // Another learner.
    const other = Buffer.alloc(16, 7).toString("base64url");
    expect(
      verifyUnsubscribeToken(
        `${version}.${other}.community_reply.${sig}`,
        schoolId,
        secret,
      ),
    ).toBeNull();
    // A changed signature, an unknown type, junk.
    const flipped = `${sig!.slice(0, -1)}${sig!.endsWith("A") ? "B" : "A"}`;
    expect(
      verifyUnsubscribeToken(
        `${version}.${account}.community_reply.${flipped}`,
        schoolId,
        secret,
      ),
    ).toBeNull();
    expect(
      verifyUnsubscribeToken(`${version}.${account}.new_sale.${sig}`, schoolId, secret),
    ).toBeNull();
    expect(verifyUnsubscribeToken("nonsense", schoolId, secret)).toBeNull();
    expect(verifyUnsubscribeToken(`${token}.extra`, schoolId, secret)).toBeNull();
  });

  it("makes no token without a secret", () => {
    expect(
      signUnsubscribeToken({ schoolId, schoolAccountId, scope: "all" }, ""),
    ).toBeNull();
    expect(
      signUnsubscribeToken({ schoolId, schoolAccountId, scope: "all" }, "  "),
    ).toBeNull();
  });
});

describe("notification email content", () => {
  it("quotes the opening words of a post as plain text", () => {
    const doc = JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "First   line" }] },
        {
          type: "paragraph",
          content: [{ type: "text", text: "<script>alert(1)</script>" }],
        },
      ],
    });
    expect(notificationExcerpt(doc)).toBe("First line <script>alert(1)</script>");
    expect(notificationExcerpt("Hi @[Ann Author](lrn_123), welcome")).toBe(
      "Hi @Ann Author, welcome",
    );
    expect(notificationExcerpt("")).toBeNull();
    expect(
      notificationExcerpt(JSON.stringify({ type: "doc", content: [] })),
    ).toBeNull();
    const long = notificationExcerpt("word ".repeat(100))!;
    expect(long.length).toBeLessThanOrEqual(161);
    expect(long).toEndWith("word…");
  });

  it("names the author, the post and its space, in every learner language", () => {
    for (const locale of LEARNER_LOCALES) {
      const translator = createLearnerTranslator(locale);
      const post = spacePostNotificationContent(translator, {
        author: "Ann",
        post: "Kiln tips",
        space: "General",
        excerpt: "Fire slowly.",
      });
      expect(post.body).toContain("Ann");
      expect(post.body).toContain("Kiln tips");
      expect(post.body).toContain("General");
      expect(post.email.subject).toContain("Kiln tips");
      expect(post.email.quote).toBe("Fire slowly.");
      expect(post.detail).toBe("Fire slowly.");
      for (const text of [post.title, post.body, post.email.subject!]) {
        expect(text).not.toContain("learnerNotifications");
      }
      const reply = commentNotificationContent(translator, {
        isReply: true,
        author: "Bo",
        post: "Kiln tips",
        excerpt: null,
      });
      expect(reply.body).toContain("Bo");
      expect(reply.email.quote).toBeUndefined();
      expect(reply.body).not.toContain("learnerNotifications");
    }
    // Without a name, the old wording.
    const anonymous = spacePostNotificationContent(createLearnerTranslator("en"), {
      author: null,
      post: "Kiln tips",
      space: "General",
      excerpt: null,
    });
    expect(anonymous.body).toBe("Someone posted in “General”.");
  });

  it("escapes what members wrote in the email", () => {
    const rendered = renderSchoolEmail({
      schoolName: "School <A>",
      paragraphs: ['Ann posted “<img src=x onerror="x">” in “General”.'],
      quote: "<script>alert(1)</script> & more",
      footer: {
        text: "Settings.",
        link: { label: "Manage", url: "https://s.test/settings" },
        unsubscribe: {
          label: "Unsubscribe",
          url: "https://s.test/unsubscribe/u1.a.b.c?x=<y>",
        },
      },
    });
    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).not.toContain("<img");
    expect(rendered.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; more");
    expect(rendered.html).toContain("https://s.test/unsubscribe/u1.a.b.c?x=&lt;y&gt;");
    expect(rendered.text).toContain("> <script>alert(1)</script> & more");
    expect(rendered.text).toContain("Unsubscribe: https://s.test/unsubscribe/");
    expect(notificationLine("New post: Ann posted", "Fire slowly.")).toBe(
      "New post: Ann posted — Fire slowly.",
    );
    expect(notificationLine("New reply", null)).toBe("New reply");
  });
});
