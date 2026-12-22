/**
 * Made-up CourseLit 0.74 databases for testing the move to 0.80
 * (docs/cli.md, section 5): every name, address and ID here is invented.
 *
 * - {@link singleTenant}: a self-hosted 0.74 with one school that uses
 *   most of 0.74: paid and free courses with progress, quizzes and a
 *   certificate, a blog post, a community with posts and reactions, a
 *   website, email marketing, and someone who unsubscribed.
 * - {@link multiTenant}: a hosted 0.74 with several schools, one deleted,
 *   and data that belongs to no school; the same person learns in two.
 * - {@link migrationsSkipped}: the single-tenant school as it looked before
 *   0.74's own data migrations (`apps/web/.migrations` on `main`) ran.
 *   It moves to the same school.
 *
 * Documents are relaxed Extended JSON, as the export reads them.
 */
import { PassThrough } from "node:stream";
import { type Bundle, createBundleWriter, readBundle } from "./index.ts";

export type V0Document = Record<string, unknown>;
export type V0Database = Record<string, V0Document[]>;

const oid = (school: number, n: number) => ({
  $oid: `6${school.toString(16).padStart(3, "0")}${n.toString(16).padStart(20, "0")}`,
});
const date = (iso: string) => ({ $date: `${iso}T09:00:00.000Z` });
const doc = (...paragraphs: string[]) => ({
  type: "doc",
  content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});
const media = (mediaId: string, mimeType = "image/png") => ({
  mediaId,
  originalFileName: `${mediaId}.png`,
  mimeType,
  size: 2048,
  access: "public",
  file: `https://media.example.test/${mediaId}`,
  thumbnail: `https://media.example.test/${mediaId}/thumb`,
});

/** 0.74's email editor style, as its emails saved it. */
const EMAIL_STYLE = {
  colors: { background: "#ffffff", foreground: "#111827", border: "#e5e7eb", accent: "#2563eb", accentForeground: "#ffffff" },
  typography: { header: { fontFamily: "Arial, sans-serif" }, text: { fontFamily: "Arial, sans-serif" }, link: { fontFamily: "Arial, sans-serif" } },
  structure: {
    page: { background: "#ffffff", foreground: "#111827", width: "600px", marginY: "20px", borderWidth: "1px", borderStyle: "solid", borderRadius: "4px" },
    section: { padding: { x: "24px", y: "16px" } },
  },
};

type SchoolOptions = {
  /** Keeps IDs apart between schools of one database. */
  index: number;
  name: string;
  title: string;
  /** Makes the school's user and resource IDs unique to it. */
  prefix: string;
  ownerEmail: string;
  learnerEmails: [string, string, string, string];
  customDomain?: string;
  deleted?: boolean;
  /** The shapes from before 0.74's data migrations ran. */
  beforeMigrations?: boolean;
};

/**
 * One whole 0.74 school. With `beforeMigrations`, the same school as 0.74
 * stored it before its data migrations: access was the learner's purchase,
 * plans hung off their course, payments were purchases, lessons had no
 * `published`, communities no slug, likes were arrays, emails plain text.
 */
function school(options: SchoolOptions): V0Database {
  const { index: s, prefix: p, beforeMigrations: old = false } = options;
  const domain = oid(s, 1);
  const id = (n: number) => oid(s, n);
  const owner = `${p}-owner`;
  const teammate = `${p}-teammate`;
  const [buyer, freeLearner, member, lead] = ["buyer", "free", "member", "lead"].map((who) => `${p}-${who}`) as [
    string,
    string,
    string,
    string,
  ];
  const paidCourse = `${p}-course-paid`;
  const freeCourse = `${p}-course-free`;
  const draftCourse = `${p}-course-draft`;
  const blogPost = `${p}-blog-1`;
  const community = `${p}-community`;
  const paidPlan = `${p}-plan-paid`;
  const freePlan = `${p}-plan-free`;
  const communityPlan = `${p}-plan-community`;
  const internalPlan = `${p}-plan-internal`;
  const lessonId = (n: number) => `${p}-lesson-${n}`;
  const post = `${p}-post-1`;
  const comment = `${p}-comment-1`;
  const reply = `${p}-reply-1`;
  const [buyerEmail, freeEmail, memberEmail, leadEmail] = options.learnerEmails;

  const header = {
    widgetId: `${p}-header`,
    name: "header",
    deleteable: false,
    shared: true,
    settings: {
      title: options.title,
      links: [
        old ? { label: "Courses", href: "/courses", isButton: false } : { label: "Products", href: "/products", isButton: false },
        { label: "Blog", href: "/blog", isButton: false },
      ],
    },
  };
  const footer = {
    widgetId: `${p}-footer`,
    name: "footer",
    deleteable: false,
    shared: true,
    settings: { sections: [{ name: "Legal", links: [{ label: "Terms", href: "/p/terms" }] }] },
  };
  const newsletterSettings = { title: "Get our letters", subtitle: "One email a month", btnText: "Subscribe" };
  const widget = (widgetId: string, name: string, settings: object, extra: object = {}) => ({
    widgetId: `${p}-${widgetId}`,
    name,
    deleteable: true,
    shared: false,
    settings,
    ...extra,
  });

  const users: V0Document[] = [
    {
      _id: id(10),
      domain,
      userId: owner,
      email: options.ownerEmail,
      name: "Olive Owner",
      active: true,
      permissions: ["course:manage", "course:manage_any", "course:publish", "course:enroll", "media:manage", "site:manage", "setting:manage", "user:manage", "community:manage"],
      purchases: [],
      subscribedToUpdates: true,
      tags: [],
      unsubscribeToken: `${p}-unsub-owner`,
      createdAt: date("2024-01-05"),
      updatedAt: date("2024-01-05"),
    },
    {
      _id: id(11),
      domain,
      userId: teammate,
      email: `teammate@${p}.example.test`,
      name: "Tess Teammate",
      active: true,
      permissions: ["course:manage", "course:enroll", "media:manage"],
      purchases: [],
      subscribedToUpdates: true,
      tags: [],
      unsubscribeToken: `${p}-unsub-teammate`,
      createdAt: date("2024-01-06"),
      updatedAt: date("2024-01-06"),
    },
    {
      _id: id(12),
      domain,
      userId: buyer,
      email: buyerEmail,
      name: "Bea Buyer",
      active: true,
      permissions: ["course:enroll", "media:manage"],
      purchases: [
        {
          _id: id(120),
          courseId: paidCourse,
          completedLessons: [lessonId(1), lessonId(2), lessonId(3)],
          accessibleGroups: [],
          certificateId: `${p}-certificate-1`,
          createdAt: date("2024-03-01"),
          updatedAt: date("2024-03-20"),
        },
      ],
      subscribedToUpdates: true,
      tags: ["customer"],
      unsubscribeToken: `${p}-unsub-buyer`,
      createdAt: date("2024-03-01"),
      updatedAt: date("2024-03-20"),
    },
    {
      _id: id(13),
      domain,
      userId: freeLearner,
      email: freeEmail,
      name: "Finn Free",
      active: true,
      permissions: ["course:enroll", "media:manage"],
      purchases: [
        {
          _id: id(130),
          courseId: freeCourse,
          completedLessons: [lessonId(4)],
          accessibleGroups: [],
          createdAt: date("2024-04-02"),
          updatedAt: date("2024-04-03"),
        },
      ],
      // Unsubscribed from marketing; stays unsubscribed after the move.
      subscribedToUpdates: false,
      tags: [],
      unsubscribeToken: `${p}-unsub-free`,
      createdAt: date("2024-04-02"),
      updatedAt: date("2024-04-03"),
    },
    {
      _id: id(14),
      domain,
      userId: member,
      email: memberEmail,
      name: "Mia Member",
      active: true,
      permissions: ["course:enroll", "media:manage"],
      purchases: [],
      subscribedToUpdates: true,
      tags: [],
      unsubscribeToken: `${p}-unsub-member`,
      createdAt: date("2024-05-01"),
      updatedAt: date("2024-05-01"),
    },
    {
      _id: id(15),
      domain,
      userId: lead,
      email: leadEmail,
      name: "Leo Lead",
      lead: "newsletter",
      active: true,
      permissions: [],
      purchases: [],
      subscribedToUpdates: true,
      tags: ["newsletter"],
      unsubscribeToken: `${p}-unsub-lead`,
      createdAt: date("2024-05-10"),
      updatedAt: date("2024-05-10"),
    },
  ];

  const course = (courseId: string, n: number, fields: V0Document): V0Document => ({
    _id: id(n),
    domain,
    courseId,
    creatorId: owner,
    creatorName: "Olive Owner",
    privacy: "public",
    type: "course",
    tags: [],
    sales: 0,
    leadMagnet: false,
    certificate: false,
    discussions: false,
    isFeatured: false,
    pageId: courseId,
    customers: [],
    createdAt: date("2024-02-01"),
    updatedAt: date("2024-02-15"),
    ...fields,
  });
  const courses: V0Document[] = [
    course(paidCourse, 20, {
      title: "Watercolor Basics",
      slug: "watercolor-basics",
      description: JSON.stringify(doc("Paint with confidence.")),
      featuredImage: media(`${p}-course-cover`),
      published: true,
      cost: 49,
      costType: "paid",
      certificate: true,
      groups: [
        { _id: `${p}-group-1`, name: "Getting started", rank: 1000, collapsed: false, lessonsOrder: [lessonId(1), lessonId(2)] },
        { _id: `${p}-group-2`, name: "Going further", rank: 2000, collapsed: false, lessonsOrder: [lessonId(3)] },
      ],
      lessons: [lessonId(1), lessonId(2), lessonId(3)],
      ...(old ? { customers: [buyer] } : { defaultPaymentPlan: paidPlan }),
    }),
    course(freeCourse, 21, {
      title: "Color Theory Primer",
      slug: "color-theory-primer",
      description: JSON.stringify(doc("A free start.")),
      published: true,
      cost: 0,
      costType: "free",
      groups: [{ _id: `${p}-group-3`, name: "Primer", rank: 1000, collapsed: false, lessonsOrder: [lessonId(4)] }],
      lessons: [lessonId(4)],
      ...(old ? { customers: [freeLearner] } : { defaultPaymentPlan: freePlan }),
    }),
    course(draftCourse, 22, {
      title: "Oil Painting (coming soon)",
      slug: "oil-painting",
      published: false,
      cost: 0,
      costType: "free",
      groups: [],
      lessons: [],
    }),
    course(blogPost, 23, {
      title: "Five brushes I love",
      slug: "five-brushes",
      type: "blog",
      isBlog: true,
      description: JSON.stringify(doc("My favourite brushes, and why.")),
      published: true,
      cost: 0,
      costType: "free",
      groups: [],
      lessons: [],
    }),
  ];

  const lesson = (n: number, courseId: string, groupId: string, fields: V0Document): V0Document => ({
    _id: id(30 + n),
    domain,
    lessonId: lessonId(n),
    courseId,
    groupId: `${p}-${groupId}`,
    creatorId: owner,
    downloadable: false,
    requiresEnrollment: true,
    published: true,
    ...fields,
    ...(old ? { published: undefined } : {}),
  });
  const quiz = {
    questions: [
      { text: "Which colors are primary?", options: [{ text: "Red, yellow, blue", correctAnswer: true }, { text: "Green, orange, purple" }] },
      { text: "Is white a pigment?", options: [{ text: "Yes", correctAnswer: true }, { text: "No" }] },
    ],
    requiresPassingGrade: true,
    passingGrade: 50,
  };
  const lessons = [
    lesson(1, paidCourse, "group-1", { title: "Your first wash", type: "text", content: doc("Wet the paper first.") }),
    lesson(2, paidCourse, "group-1", { title: "Check yourself", type: "quiz", content: quiz, ...(old ? { requiresEnrollment: undefined } : {}) }),
    lesson(3, paidCourse, "group-2", { title: "Layering", type: "text", content: doc("Let each layer dry.") }),
    lesson(4, freeCourse, "group-3", { title: "The color wheel", type: "text", requiresEnrollment: false, content: doc("Twelve hues.") }),
  ].map((item) => Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined)));

  const plan = (planId: string, n: number, fields: V0Document): V0Document => ({
    _id: id(n),
    domain,
    planId,
    userId: owner,
    archived: false,
    internal: false,
    includedProducts: [],
    createdAt: date("2024-02-01"),
    updatedAt: date("2024-02-01"),
    ...fields,
  });
  const paymentplans: V0Document[] = [
    plan(internalPlan, 40, { name: "Internal Payment Plan", type: "free", internal: true, entityId: "internal" }),
    old
      ? plan(communityPlan, 43, { name: "Free", type: "free" })
      : plan(communityPlan, 43, { name: "Free", type: "free", entityId: community, entityType: "community" }),
    ...(old
      ? []
      : [
          plan(paidPlan, 41, { name: "Paid", type: "onetime", oneTimeAmount: 49, entityId: paidCourse, entityType: "course" }),
          plan(freePlan, 42, { name: "Free", type: "free", entityId: freeCourse, entityType: "course" }),
        ]),
  ];

  const membership = (membershipId: string, n: number, fields: V0Document): V0Document => ({
    _id: id(n),
    domain,
    membershipId: `${p}-${membershipId}`,
    sessionId: `${p}-${membershipId}-session`,
    status: "active",
    isIncludedInPlan: false,
    createdAt: date("2024-03-01"),
    updatedAt: date("2024-03-01"),
    ...fields,
  });
  const memberships: V0Document[] = [
    membership("membership-owner-community", 50, {
      userId: owner,
      entityId: community,
      entityType: "community",
      paymentPlanId: internalPlan,
      role: "moderate",
      joiningReason: "Joined as creator",
    }),
    membership("membership-member-community", 51, {
      userId: member,
      entityId: community,
      entityType: "community",
      paymentPlanId: communityPlan,
      role: "comment",
      joiningReason: "To paint with others",
    }),
    ...(old
      ? []
      : [
          membership("membership-buyer", 52, { userId: buyer, entityId: paidCourse, entityType: "course", paymentPlanId: paidPlan, createdAt: date("2024-03-01") }),
          membership("membership-free", 53, { userId: freeLearner, entityId: freeCourse, entityType: "course", paymentPlanId: freePlan, createdAt: date("2024-04-02") }),
        ]),
  ];

  const payments: V0Database = old
    ? {
        purchases: [
          {
            _id: id(60),
            domain,
            orderId: `${p}-order-1`,
            courseId: paidCourse,
            purchasedBy: buyer,
            purchasedOn: date("2024-03-01"),
            paymentMethod: "stripe",
            paymentId: `pi_${p}_order_1`,
            amount: 49,
            currencyISOCode: "USD",
            status: "success",
          },
          // A checkout the learner left: no money, no access.
          {
            _id: id(61),
            domain,
            orderId: `${p}-order-2`,
            courseId: paidCourse,
            purchasedBy: lead,
            purchasedOn: date("2024-05-11"),
            paymentMethod: "stripe",
            amount: 49,
            currencyISOCode: "USD",
            status: "initiated",
          },
        ],
      }
    : {
        invoices: [
          {
            _id: id(60),
            domain,
            invoiceId: `${p}-order-1`,
            membershipId: `${p}-membership-buyer`,
            membershipSessionId: `${p}-membership-buyer-session`,
            amount: 49,
            currencyISOCode: "USD",
            status: "paid",
            paymentProcessor: "stripe",
            paymentProcessorEntityId: `pi_${p}_order_1`,
            paymentProcessorTransactionId: `pi_${p}_order_1`,
            createdAt: date("2024-03-01"),
            updatedAt: date("2024-03-01"),
          },
        ],
        // 0.74 kept the purchase it migrated, and the one with no access.
        purchases: [
          {
            _id: id(62),
            domain,
            orderId: `${p}-order-1`,
            courseId: paidCourse,
            purchasedBy: buyer,
            purchasedOn: date("2024-03-01"),
            paymentMethod: "stripe",
            paymentId: `pi_${p}_order_1`,
            amount: 49,
            currencyISOCode: "USD",
            status: "success",
          },
          {
            _id: id(61),
            domain,
            orderId: `${p}-order-2`,
            courseId: paidCourse,
            purchasedBy: lead,
            purchasedOn: date("2024-05-11"),
            paymentMethod: "stripe",
            amount: 49,
            currencyISOCode: "USD",
            status: "initiated",
          },
        ],
      };

  const communities: V0Document[] = [
    {
      _id: id(70),
      domain,
      communityId: community,
      name: "Painters' Circle",
      description: doc("Share your work."),
      banner: doc("Welcome, painters."),
      enabled: true,
      categories: ["General", "Critique"],
      autoAcceptMembers: true,
      joiningReasonText: "Why do you want to join?",
      pageId: `${p}-community-page`,
      deleted: false,
      defaultPaymentPlan: communityPlan,
      createdAt: date("2024-05-01"),
      updatedAt: date("2024-05-01"),
      ...(old ? { paymentPlans: [communityPlan] } : { slug: `${p}-community-page` }),
    },
  ];
  const likes = (users: string[]) => (old ? { likes: users } : {});
  const communityposts: V0Document[] = [
    {
      _id: id(71),
      domain,
      postId: post,
      communityId: community,
      userId: member,
      title: "My first wash",
      content: "Feedback welcome!",
      category: "Critique",
      media: [],
      pinned: false,
      deleted: false,
      commentsCount: 1,
      createdAt: date("2024-05-02"),
      updatedAt: date("2024-05-02"),
      ...likes([owner, buyer]),
    },
  ];
  const communitycomments: V0Document[] = [
    {
      _id: id(72),
      domain,
      commentId: comment,
      postId: post,
      communityId: community,
      userId: owner,
      content: "Lovely gradient.",
      media: [],
      deleted: false,
      createdAt: date("2024-05-03"),
      updatedAt: date("2024-05-03"),
      ...likes([member]),
      replies: [
        {
          _id: id(73),
          replyId: reply,
          userId: member,
          content: "Thank you!",
          media: [],
          deleted: false,
          createdAt: date("2024-05-04"),
          updatedAt: date("2024-05-04"),
          ...likes([owner]),
        },
      ],
    },
  ];
  const reaction = (n: number, entityType: string, entityId: string, userId: string, extra: V0Document = {}) => ({
    _id: id(n),
    domain,
    communityId: community,
    entityType,
    entityId,
    postId: post,
    emoji: "❤️",
    userId,
    createdAt: date("2024-05-05"),
    updatedAt: date("2024-05-05"),
    ...extra,
  });
  const communityreactions: V0Document[] = old
    ? []
    : [
        reaction(74, "post", post, owner),
        reaction(75, "post", post, buyer),
        reaction(76, "comment", comment, member, { commentId: comment }),
        reaction(77, "reply", reply, owner, { commentId: comment }),
      ];

  const email = (emailId: string, subject: string, body: string, fields: V0Document = {}): V0Document => ({
    emailId,
    subject,
    delayInMillis: 0,
    published: true,
    content: old
      ? body
      : {
          style: EMAIL_STYLE,
          meta: { previewText: "" },
          content: [{ blockType: "text", settings: { content: body } }],
        },
    ...fields,
  });
  const sequences: V0Document[] = [
    {
      _id: id(80),
      domain,
      sequenceId: `${p}-broadcast-1`,
      type: "broadcast",
      title: "Spring class",
      creatorId: owner,
      status: "active",
      filter: { aggregator: "or", filters: [] },
      trigger: { type: "date:occurred" },
      report: { broadcast: { sentAt: date("2024-06-01") } },
      emails: [email(`${p}-email-1`, "Spring class is open", "Hi {{subscriber.name}}, spring class is open.")],
      emailsOrder: [`${p}-email-1`],
      entrants: [],
      from: { name: "Olive" },
      createdAt: date("2024-05-30"),
      updatedAt: date("2024-06-01"),
    },
    {
      _id: id(81),
      domain,
      sequenceId: `${p}-sequence-1`,
      type: "sequence",
      title: "Welcome series",
      creatorId: owner,
      status: "active",
      filter: { aggregator: "or", filters: [] },
      trigger: { type: "product:purchased", data: paidCourse },
      report: {},
      emails: [
        email(`${p}-email-2`, "Welcome aboard", "Glad you're here."),
        email(`${p}-email-3`, "Your next step", "Try the layering lesson.", { delayInMillis: 86_400_000 }),
      ],
      emailsOrder: [`${p}-email-2`, `${p}-email-3`],
      entrants: [buyer],
      createdAt: date("2024-02-20"),
      updatedAt: date("2024-02-20"),
    },
  ];

  const page = (pageId: string, n: number, type: string, layout: V0Document[], fields: V0Document = {}): V0Document => ({
    _id: id(n),
    domain,
    pageId,
    type,
    creatorId: owner,
    name: pageId,
    layout,
    draftLayout: layout,
    deleteable: false,
    deleted: false,
    robotsAllowed: true,
    createdAt: date("2024-01-05"),
    updatedAt: date("2024-02-15"),
    ...fields,
  });
  const homeLayout: V0Document[] = [
    { widgetId: header.widgetId, name: "header", deleteable: false, shared: true },
    widget("hero", "hero", {
      title: options.title,
      description: doc("Learn to paint, one wash at a time."),
      buttonCaption: "Start free",
      buttonAction: "/p/color-theory-primer",
      youtubeLink: old ? "aqz-KE-bpKQ" : "https://www.youtube.com/watch?v=aqz-KE-bpKQ",
    }),
    ...(old
      ? [
          widget("sample-media", "media", { media: { mediaId: "dM3L-CVOXLGv3XxsnRUd_D3SD-S5hCkuTzTx432L" } }),
          { widgetId: `${p}-newsletter`, name: "newsletter-signup", deleteable: true, shared: true },
        ]
      : [widget("newsletter", "newsletter-signup", newsletterSettings)]),
    { widgetId: footer.widgetId, name: "footer", deleteable: false, shared: true },
  ];
  const pages: V0Document[] = [
    page("homepage", 90, "site", homeLayout, { title: options.title, description: "Painting classes" }),
    page(paidCourse, 91, "product", [
      { widgetId: header.widgetId, name: "header", deleteable: false, shared: true },
      widget("banner", "banner", { title: "Watercolor Basics", description: doc("Paint with confidence."), buttonCaption: "Buy now" }, { deleteable: false }),
      { widgetId: footer.widgetId, name: "footer", deleteable: false, shared: true },
    ], { entityId: paidCourse }),
    page("terms", 92, "site", [
      { widgetId: header.widgetId, name: "header", deleteable: false, shared: true },
      widget("terms-content", "rich-text", { text: doc("Be kind.") }),
      { widgetId: footer.widgetId, name: "footer", deleteable: false, shared: true },
    ], { title: "Terms" }),
  ];

  const sharedWidgets = old
    ? { header, footer, "newsletter-signup": { widgetId: `${p}-newsletter`, name: "newsletter-signup", shared: true, settings: newsletterSettings } }
    : { header, footer };

  return {
    domains: [
      {
        _id: domain,
        name: options.name,
        email: options.ownerEmail,
        deleted: options.deleted === true,
        firstRun: false,
        ...(options.customDomain ? { customDomain: options.customDomain } : {}),
        settings: {
          title: options.title,
          subtitle: "Painting, step by step",
          currencyISOCode: "USD",
          logo: media(`${p}-logo`),
          hideCourseLitBranding: false,
          ...(old ? {} : { logins: ["email"] }),
        },
        sharedWidgets,
        draftSharedWidgets: structuredClone(sharedWidgets),
        features: [],
        tags: ["customer", "newsletter"],
        createdAt: date("2024-01-05"),
        updatedAt: date("2024-06-01"),
      },
    ],
    users,
    courses,
    lessons,
    paymentplans,
    memberships,
    ...payments,
    lessonevaluations: [
      { _id: id(100), domain, lessonId: lessonId(2), userId: buyer, pass: true, requiresPassingGrade: true, score: 100, passingGrade: 50 },
    ],
    certificatetemplates: [
      {
        _id: id(101),
        domain,
        templateId: `${p}-template-1`,
        courseId: paidCourse,
        title: "Certificate of completion",
        subtitle: "Watercolor Basics",
        description: "For finishing every lesson.",
        signatureName: "Olive Owner",
        signatureDesignation: "Teacher",
        createdAt: date("2024-02-10"),
        updatedAt: date("2024-02-10"),
      },
    ],
    certificates: [
      { _id: id(102), domain, certificateId: `${p}-certificate-1`, userId: buyer, courseId: paidCourse, createdAt: date("2024-03-20"), updatedAt: date("2024-03-20") },
    ],
    communities,
    communityposts,
    communitycomments,
    communityreactions,
    communitypostsubscribers: [
      { _id: id(103), domain, postId: post, userId: member, subscription: true, subscriptionId: `${p}-post-subscription-1`, createdAt: date("2024-05-02"), updatedAt: date("2024-05-02") },
    ],
    pages,
    sequences,
    emailtemplates: [
      {
        _id: id(104),
        domain,
        templateId: `${p}-template-email`,
        title: "Monthly letter",
        creatorId: owner,
        content: { style: EMAIL_STYLE, meta: { previewText: "" }, content: [{ blockType: "text", settings: { content: "This month in the studio." } }] },
      },
    ],
    usersegments: [
      { _id: id(105), domain, segmentId: `${p}-segment-1`, name: "Customers", userId: owner, filter: { aggregator: "and", filters: [{ name: "tag", condition: "Has", value: "customer" }] } },
    ],
    notifications: [
      {
        _id: id(106),
        domain,
        notificationId: `${p}-notification-1`,
        userId: member,
        forUserId: owner,
        activityType: "community_post_created",
        entityId: post,
        read: false,
        metadata: { communityId: community, postId: post },
        createdAt: date("2024-05-02"),
        updatedAt: date("2024-05-02"),
      },
    ],
    notificationpreferences: [
      { _id: id(107), domain, userId: owner, activityType: "community_post_created", channels: ["app", "email"], createdAt: date("2024-05-01"), updatedAt: date("2024-05-01") },
    ],
    // Sign-in state and secrets: never exported.
    sessions: [{ _id: id(110), domain, userId: id(10), token: `${p}-session-token`, expiresAt: date("2030-01-01") }],
    accounts: [{ _id: id(111), domain, userId: id(10), providerId: "google", accountId: `${p}-google`, accessToken: `${p}-access-token`, refreshToken: `${p}-refresh-token` }],
    apikeys: [{ _id: id(112), domain, keyId: `${p}-key`, key: `${p}-api-key-secret`, name: "Zapier" }],
  };
}

function merge(...databases: V0Database[]): V0Database {
  const merged: V0Database = {};
  for (const database of databases) {
    for (const [name, documents] of Object.entries(database)) {
      merged[name] = [...(merged[name] ?? []), ...documents];
    }
  }
  return merged;
}

const STUDIO = {
  index: 1,
  name: "brushstrokes",
  title: "Brushstrokes Studio",
  prefix: "bs",
  ownerEmail: "olive@brushstrokes.example.test",
  learnerEmails: [
    "bea@learners.example.test",
    "finn@learners.example.test",
    "mia@learners.example.test",
    "leo@learners.example.test",
  ],
} satisfies SchoolOptions;

/** A self-hosted 0.74 with one school. */
export const singleTenant: V0Database = school(STUDIO);

/** The same school before 0.74's data migrations ran. */
export const migrationsSkipped: V0Database = school({ ...STUDIO, beforeMigrations: true });

/**
 * A hosted 0.74: two live schools and a deleted one, with data of no
 * school. The person behind `bea@learners.example.test` learns in both
 * live schools.
 */
export const multiTenant: V0Database = merge(
  school({ ...STUDIO, index: 2, prefix: "bs2" }),
  school({
    index: 3,
    name: "riverside-yoga",
    title: "Riverside Yoga",
    prefix: "ry",
    ownerEmail: "ravi@riverside.example.test",
    customDomain: "learn.riverside.example.test",
    learnerEmails: [
      "bea@learners.example.test",
      "sam@learners.example.test",
      "uma@learners.example.test",
      "ned@learners.example.test",
    ],
  }),
  school({
    index: 4,
    name: "closed-school",
    title: "Closed School",
    prefix: "cs",
    ownerEmail: "carl@closed.example.test",
    deleted: true,
    learnerEmails: [
      "bea@learners.example.test",
      "x1@learners.example.test",
      "x2@learners.example.test",
      "x3@learners.example.test",
    ],
  }),
  {
    // The hosted platform's own records, of no school.
    customers: [{ _id: oid(9, 1), email: "olive@brushstrokes.example.test", name: "Olive Owner", createdAt: date("2024-01-05") }],
    subscribers: [{ _id: oid(9, 2), subscriberId: "sub-1", email: "olive@brushstrokes.example.test", subscriptionStatus: "active", subscribedToUpdates: true }],
  },
);

/** The schools of a fixture database, as `domains` lists them. */
export function fixtureSchools(database: V0Database) {
  return (database.domains ?? []).map((domain) => ({
    id: (domain._id as { $oid: string }).$oid,
    name: String(domain.name),
    customDomain: typeof domain.customDomain === "string" ? domain.customDomain : null,
    deleted: domain.deleted === true,
  }));
}

const belongsTo = (document: V0Document, schoolId: string) =>
  (document.domain as { $oid?: string } | undefined)?.$oid === schoolId;

/**
 * Reads a fixture database the way the export reads MongoDB (the CLI's
 * `V0Source`).
 */
export function fixtureSource(database: V0Database) {
  return {
    async schools() {
      return fixtureSchools(database);
    },
    async collections() {
      return Object.keys(database);
    },
    async domain(schoolId: string) {
      const found = (database.domains ?? []).find(
        (domain) => (domain._id as { $oid: string }).$oid === schoolId,
      );
      return found ? JSON.stringify(found) : null;
    },
    async *documents(collection: string, schoolId: string) {
      for (const document of database[collection] ?? []) {
        if (belongsTo(document, schoolId)) yield JSON.stringify(document);
      }
    },
  };
}

/**
 * The bundle of one school of a fixture database, written and read back
 * in the bundle format. `omit` leaves collections out, as the export does
 * with sign-in state.
 */
export async function fixtureBundle(
  database: V0Database,
  name: string,
  options: { omit?: Iterable<string> } = {},
): Promise<Bundle> {
  const omit = new Set(options.omit ?? []);
  const found = fixtureSchools(database).find((item) => item.name === name);
  if (!found) throw new Error(`The fixture has no school ${name}.`);
  const source = fixtureSource(database);
  const pipe = new PassThrough();
  const reading = readBundle(pipe);
  const writer = createBundleWriter(pipe, {
    createdAt: "2026-12-22T00:00:00.000Z",
    writtenBy: "fixture",
    source: { domainId: found.id, name: found.name },
  });
  await writer.add("domains", (await source.domain(found.id))!);
  for (const collection of Object.keys(database).filter((item) => item !== "domains" && !omit.has(item)).sort()) {
    for await (const document of source.documents(collection, found.id)) await writer.add(collection, document);
  }
  await writer.finish();
  return reading;
}
