import {
  type AudienceSize,
  parseCreatorProfile,
  type SellKind,
} from "@/lib/creator-profile";

export type ChecklistKey =
  | "pay"
  | "mail"
  | "legal"
  | "home"
  | "domain"
  | "ai"
  | "learners"
  | "welcome"
  | "course"
  | "team";

export type ChecklistEntry = { key: ChecklistKey; done: boolean };

export type SchoolOnboardingState = {
  status: "in_progress" | "complete";
  step: string;
  draft: Record<string, unknown>;
  checklistHidden: boolean;
  resumePromptHidden: boolean;
  checklist: ChecklistEntry[];
  billing: {
    required: boolean;
    entitled: boolean;
    paid?: boolean;
    /** When the CourseLit trial ends; null when the school is not trialing. */
    trialEndsAt?: string | null;
  };
  updatedAt: string;
};

export type ChecklistItemDefinition = {
  key: ChecklistKey;
  title: string;
  why: string;
  cta: string;
};

export type ChecklistGroupDefinition = {
  name: string;
  items: ChecklistItemDefinition[];
};

export const CHECKLIST_GROUPS: ChecklistGroupDefinition[] = [
  {
    name: "Get ready to sell",
    items: [
      {
        key: "pay",
        title: "Connect payments",
        why: "Then add a price to your community, or any course or download.",
        cta: "Connect payments",
      },
      {
        key: "mail",
        title: "Add your mailing address",
        why: "Required by anti-spam law before you can send any email.",
        cta: "Add address",
      },
      {
        key: "legal",
        title: "Review and publish your Terms of use and Privacy policy",
        why: "They start as drafts with basic text. Make them fit your school, then publish: your footer and checkout link to them once they're published.",
        cta: "Review them",
      },
    ],
  },
  {
    name: "Make it yours",
    items: [
      {
        key: "home",
        title: "Edit your homepage",
        why: "Add sections in the page editor, like a Grid of testimonials or a Hero about you.",
        cta: "Open page editor",
      },
      {
        key: "domain",
        title: "Connect your own domain",
        why: "Use an address like learn.yourschool.com.",
        cta: "Add domain",
      },
      {
        key: "ai",
        title: "Connect your AI assistant",
        why: "Run your school from Claude, ChatGPT, Cursor and others.",
        cta: "Connect",
      },
    ],
  },
  {
    name: "Bring people in",
    items: [
      {
        key: "learners",
        title: "Invite your first members",
        why: "Share your join link, or import the contacts you already have.",
        cta: "Invite people",
      },
      {
        key: "welcome",
        title: "Set up a welcome email",
        why: "Greet every new member automatically.",
        cta: "Create welcome email",
      },
      {
        key: "course",
        title: "Create a course",
        why: "Teach with lessons and videos, and include it in your community.",
        cta: "Create course",
      },
      {
        key: "team",
        title: "Invite a team member",
        why: "Share the work with a co-teacher or assistant.",
        cta: "Invite",
      },
    ],
  },
];

export const CHECKLIST_KEYS: ChecklistKey[] = CHECKLIST_GROUPS.flatMap((g) =>
  g.items.map((i) => i.key),
);

export type ChecklistProgress = {
  total: number;
  doneCount: number;
  percent: number;
  allDone: boolean;
  /** First item, in display order, that is not done yet. */
  firstTodo: ChecklistKey | null;
  isDone: (key: ChecklistKey) => boolean;
};

export function summarizeChecklist(
  entries: readonly ChecklistEntry[] | undefined,
  /** Display order; the default checklist's when not given. */
  order: readonly ChecklistKey[] = CHECKLIST_KEYS,
): ChecklistProgress {
  const done = new Set((entries ?? []).filter((e) => e.done).map((e) => e.key));
  const total = order.length;
  const doneCount = order.filter((k) => done.has(k)).length;
  return {
    total,
    doneCount,
    percent: Math.round((doneCount / total) * 100),
    allDone: doneCount === total,
    firstTodo: order.find((k) => !done.has(k)) ?? null,
    isDone: (key) => done.has(key),
  };
}

// ------------------------------------------------------------ tailoring (#1018)

/** What the checklist is tailored to: the wizard's answers and first offer. */
export type ChecklistContext = {
  sell: SellKind[];
  audience: AudienceSize | null;
  /** The first offer made in the wizard. */
  offer: "course" | "community" | "download" | null;
  /** The first offer is a free download for emails. */
  leadMagnet: boolean;
};

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Reads the tailoring context from the stored wizard draft. */
export function checklistContextFromDraft(draft: unknown): ChecklistContext {
  const raw = obj(draft);
  const profile = parseCreatorProfile(raw.profile);
  const offer =
    raw.offer === "course" || raw.offer === "community" || raw.offer === "download"
      ? raw.offer
      : null;
  const download = obj(raw.download);
  return {
    sell: profile.sell,
    audience: profile.audience,
    offer,
    leadMagnet:
      offer === "download" && raw.price !== "paid" && download.leadMagnet === true,
  };
}

/** Whether the school is built around its community, so community copy fits. */
export function isCommunityFocused(ctx: ChecklistContext): boolean {
  if (ctx.offer === "community") return true;
  if (ctx.offer) return ctx.sell.includes("community");
  // Without a first offer, only the answers say; no answers keeps the default.
  return ctx.sell.length === 0 || ctx.sell.includes("community");
}

function joinKinds(kinds: string[]): string {
  if (kinds.length <= 1) return kinds[0] ?? "";
  return `${kinds.slice(0, -1).join(", ")} or ${kinds[kinds.length - 1]}`;
}

/** The checklist's words for this creator. Only `why` and titles change. */
function tailorItem(
  item: ChecklistItemDefinition,
  ctx: ChecklistContext,
): ChecklistItemDefinition {
  const community = isCommunityFocused(ctx);
  const coaching = ctx.sell.includes("coaching");
  switch (item.key) {
    case "pay": {
      if (community && !ctx.sell.length) return item;
      const kinds = new Set<string>();
      if (ctx.offer === "community" || ctx.sell.includes("community")) {
        kinds.add("your community");
      }
      if (ctx.offer === "course" || ctx.sell.includes("course") || coaching) {
        kinds.add("your courses");
      }
      if ((ctx.offer === "download" && !ctx.leadMagnet) || ctx.sell.includes("download")) {
        kinds.add("your downloads");
      }
      if (!kinds.size) return { ...item, why: "Then add a price to any course or download." };
      return { ...item, why: `Then add a price to ${joinKinds([...kinds])}.` };
    }
    case "learners":
      if (community) return item;
      if (ctx.leadMagnet) {
        return {
          ...item,
          title: "Share your free download",
          why: "Post its link where your audience is, or import the contacts you already have.",
          cta: "Add contacts",
        };
      }
      return {
        ...item,
        title: "Invite your first learners",
        why: "Share your course or download link, or import the contacts you already have.",
      };
    case "welcome":
      if (ctx.leadMagnet) {
        return {
          ...item,
          why: "Follow up with everyone who gets your free download.",
        };
      }
      return community
        ? item
        : { ...item, why: "Greet every new learner or subscriber automatically." };
    case "course":
      if (coaching) {
        return {
          ...item,
          why: "Teach with lessons, and add a Live session block for each coaching call.",
        };
      }
      return community
        ? item
        : { ...item, why: "Teach with lessons and videos, free or paid." };
    default:
      return item;
  }
}

function moveFirst<T>(items: T[], pick: (item: T) => boolean): T[] {
  const index = items.findIndex(pick);
  if (index <= 0) return items;
  return [items[index]!, ...items.slice(0, index), ...items.slice(index + 1)];
}

/**
 * The checklist ordered and worded for this creator (#1018). Getting ready
 * to sell always comes first. A creator with an audience brings people in
 * before polishing the site; someone who sells courses (or coaches) but
 * started with something else creates a course first; a free download for
 * emails puts the welcome email first. Without answers or an offer it is
 * the default checklist.
 */
export function tailoredChecklistGroups(
  ctx: ChecklistContext | null,
): ChecklistGroupDefinition[] {
  if (!ctx) return CHECKLIST_GROUPS;
  let groups = CHECKLIST_GROUPS.map((group) => ({
    ...group,
    items: group.items.map((item) => tailorItem(item, ctx)),
  }));
  if (ctx.audience === "large") {
    const [sell, ...rest] = groups;
    groups = [sell!, ...moveFirst(rest, (group) => group.name === "Bring people in")];
  }
  groups = groups.map((group) => {
    if (group.name !== "Bring people in") return group;
    let items = group.items;
    if (
      (ctx.sell.includes("course") || ctx.sell.includes("coaching")) &&
      ctx.offer !== "course"
    ) {
      items = moveFirst(items, (item) => item.key === "course");
    } else if (ctx.leadMagnet) {
      items = moveFirst(items, (item) => item.key === "welcome");
    }
    return { ...group, items };
  });
  return groups;
}

export function checklistOrder(groups: readonly ChecklistGroupDefinition[]): ChecklistKey[] {
  return groups.flatMap((group) => group.items.map((item) => item.key));
}

type PageSummary = { id: string; slug: string; status: string };

/**
 * Picks the website page the "legal" item should open: the first of Terms and
 * Privacy that is not published yet, falling back to Terms.
 */
export function pickLegalPage(pages: readonly PageSummary[]): PageSummary | null {
  const terms = pages.find((p) => p.slug === "terms");
  const privacy = pages.find((p) => p.slug === "privacy");
  const unpublished = [terms, privacy].find((p) => p && p.status !== "published");
  return unpublished ?? terms ?? privacy ?? null;
}

export function pickHomePage(pages: readonly PageSummary[]): PageSummary | null {
  return pages.find((p) => p.slug === "") ?? null;
}

export function pageEditorHref(pageId: string, redirectTo: string): string {
  return `/pages/${encodeURIComponent(pageId)}/edit?redirectTo=${encodeURIComponent(redirectTo)}`;
}

/**
 * The admin page each checklist item opens. `legal` and `home` open a website
 * page in the editor, which needs the page list first, so they have none.
 */
export function checklistItemHref(key: ChecklistKey): string | null {
  switch (key) {
    case "pay":
      return "/settings?tab=payment";
    case "mail":
      return "/marketing/settings";
    case "domain":
      return "/website/settings?tab=domain";
    case "ai":
      return "/settings?tab=ai-assistants";
    case "learners":
      return "/contacts";
    case "welcome":
      return "/marketing/sequences";
    case "course":
      return "/products/new";
    case "team":
      return "/settings?tab=team";
    case "legal":
    case "home":
      return null;
  }
}

export function checklistItem(
  key: ChecklistKey,
  groups: readonly ChecklistGroupDefinition[] = CHECKLIST_GROUPS,
): ChecklistItemDefinition {
  for (const group of groups) {
    const item = group.items.find((entry) => entry.key === key);
    if (item) return item;
  }
  throw new Error(`unknown checklist item: ${key}`);
}
