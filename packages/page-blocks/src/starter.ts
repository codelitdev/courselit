/**
 * Starter copy for blocks a creator adds in the page editor, keyed by block
 * name. The page builder's own block defaults describe a different product, so
 * CourseLit gives new blocks placeholder copy about courses and communities
 * instead. The builder writes it into a block when it's added, and it's saved
 * with the page like text the creator typed.
 *
 * Only blocks whose built-in copy or links don't fit a school are listed. The
 * footer's copyright comes from the school name (see `./copyright`).
 */
export type CourseLitBlockStarterSettings = Partial<
  Record<string, Record<string, unknown>>
>;

/** Returns fresh starter copy, so list items get their own ids each time. */
export function courseLitBlockStarterSettings(
  newId: () => string = () => crypto.randomUUID(),
): CourseLitBlockStarterSettings {
  return {
    hero: {
      title: "Learn something new, at your own pace",
      buttonCaption: "Browse courses",
      buttonAction: "/products",
      secondaryButtonCaption: "Read the blog",
      secondaryButtonAction: "/blog",
    },
    content: {
      title: "Tell your story",
      body: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "Use this space to explain what you teach, who it is for, and what your students will be able to do.",
              },
            ],
          },
        ],
      },
    },
    faq: {
      items: [
        {
          id: newId(),
          question: "Who is this for?",
          answer:
            "Describe who your courses are for and what they should know before they start.",
        },
        {
          id: newId(),
          question: "How do I get started?",
          answer: "Explain how to sign up and what students get once they join.",
        },
        {
          id: newId(),
          question: "How long do I have access?",
          answer: "Tell students how long they can keep learning after they join.",
        },
        {
          id: newId(),
          question: "How can I get in touch?",
          answer:
            "Tell visitors how to reach you with questions this page doesn't answer.",
        },
      ],
    },
    featured: {
      title: "What you'll get",
      items: [
        {
          title: "Learn at your pace",
          description: "Describe how students move through your lessons.",
          icon: "BookOpen",
        },
        {
          title: "Practical lessons",
          description: "Describe what students will be able to do after each lesson.",
          icon: "GraduationCap",
        },
        {
          title: "A community",
          description: "Describe how students can learn from you and each other.",
          icon: "Users",
        },
        {
          title: "Stay up to date",
          description: "Describe how you keep your students in the loop.",
          icon: "Mail",
        },
      ],
    },
    pricing: {
      tiers: [
        {
          name: "Free",
          price: "$0",
          description: "A short line on who this plan is for.",
          features: ["First benefit", "Second benefit", "Third benefit"],
          buttonCaption: "Get started",
          buttonAction: "/products",
        },
        {
          name: "Course",
          price: "$49",
          description: "A short line on who this plan is for.",
          features: ["Everything in Free", "Another benefit", "One more benefit"],
          buttonCaption: "Enroll now",
          buttonAction: "/products",
          highlighted: true,
        },
        {
          name: "All access",
          price: "$99",
          description: "A short line on who this plan is for.",
          features: ["Everything in Course", "Another benefit", "One more benefit"],
          buttonCaption: "Join now",
          buttonAction: "/products",
        },
      ],
    },
    banner: {
      title: "Ready to start learning?",
      buttonCaption: "Browse courses",
      buttonAction: "/products",
      secondaryButtonCaption: "Read the blog",
      secondaryButtonAction: "/blog",
    },
    grid: {
      title: "Start learning today",
      items: [
        {
          title: "Courses",
          description: "Learn step by step with structured lessons.",
          icon: "BookOpen",
          mediaAlignment: "top",
          buttonCaption: "Browse courses",
          buttonAction: "/products",
        },
        {
          title: "Blog",
          description: "Read articles and tips from your teacher.",
          icon: "Newspaper",
          mediaAlignment: "top",
          buttonCaption: "Read articles",
          buttonAction: "/blog",
        },
        {
          title: "Community",
          description: "Learn alongside other students.",
          icon: "Users",
          mediaAlignment: "top",
          buttonCaption: "Join",
          buttonAction: "/join",
        },
      ],
    },
    marquee: {
      items: [
        { id: newId(), text: "Courses" },
        { id: newId(), text: "Lessons" },
        { id: newId(), text: "Community" },
        { id: newId(), text: "Certificates" },
      ],
    },
  };
}
