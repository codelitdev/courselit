import { describe, expect, it } from "bun:test";
import { overviewNextStep } from "@/lib/overview-onboarding";
import {
  CHECKLIST_GROUPS,
  CHECKLIST_KEYS,
  type ChecklistContext,
  checklistContextFromDraft,
  checklistItem,
  checklistOrder,
  summarizeChecklist,
  tailoredChecklistGroups,
} from "./checklist-model";

const ctx = (over: Partial<ChecklistContext> = {}): ChecklistContext => ({
  sell: [],
  audience: null,
  offer: null,
  leadMagnet: false,
  ...over,
});

const allCopy = (groups: ReturnType<typeof tailoredChecklistGroups>) =>
  groups.flatMap((group) => group.items.map((item) => `${item.title} ${item.why}`)).join(" ");

describe("checklist context", () => {
  it("reads the answers and first offer from the wizard draft", () => {
    expect(
      checklistContextFromDraft({
        profile: { sell: ["course"], audience: "small" },
        offer: "download",
        price: "free",
        download: { leadMagnet: true },
      }),
    ).toEqual({ sell: ["course"], audience: "small", offer: "download", leadMagnet: true });
    expect(checklistContextFromDraft(null)).toEqual(ctx());
    expect(
      checklistContextFromDraft({ offer: "download", price: "paid", download: { leadMagnet: true } })
        .leadMagnet,
    ).toBe(false);
  });
});

describe("tailored checklist (#1018)", () => {
  it("is the default checklist without answers or an offer", () => {
    expect(tailoredChecklistGroups(null)).toBe(CHECKLIST_GROUPS);
    expect(tailoredChecklistGroups(ctx())).toEqual(CHECKLIST_GROUPS);
    expect(checklistOrder(tailoredChecklistGroups(ctx()))).toEqual(CHECKLIST_KEYS);
  });

  it("keeps the community copy for a community school", () => {
    const groups = tailoredChecklistGroups(ctx({ offer: "community", sell: ["community"] }));
    expect(checklistItem("course", groups).why).toContain("include it in your community");
    expect(checklistItem("learners", groups).title).toBe("Invite your first members");
  });

  it("drops community copy for a course-only creator", () => {
    const groups = tailoredChecklistGroups(ctx({ offer: "course", sell: ["course"] }));
    expect(allCopy(groups)).not.toContain("community");
    expect(checklistItem("pay", groups).why).toBe("Then add a price to your courses.");
    expect(checklistItem("learners", groups).title).toBe("Invite your first learners");
    expect(checklistItem("welcome", groups).why).not.toContain("member");
  });

  it("drops community copy for a download-only creator, even without answers", () => {
    const groups = tailoredChecklistGroups(ctx({ offer: "download" }));
    expect(allCopy(groups)).not.toContain("community");
    expect(checklistItem("pay", groups).why).toBe("Then add a price to your downloads.");
  });

  it("leads a free download for emails with the welcome email", () => {
    const groups = tailoredChecklistGroups(ctx({ offer: "download", leadMagnet: true }));
    const bring = groups.find((group) => group.name === "Bring people in")!;
    expect(bring.items[0]?.key).toBe("welcome");
    expect(checklistItem("learners", groups).title).toBe("Share your free download");
    expect(checklistItem("welcome", groups).why).toContain("free download");
  });

  it("asks a coach to create a course with live sessions first", () => {
    const groups = tailoredChecklistGroups(ctx({ offer: "community", sell: ["coaching"] }));
    const bring = groups.find((group) => group.name === "Bring people in")!;
    expect(bring.items[0]?.key).toBe("course");
    expect(checklistItem("course", groups).why).toContain("Live session");
  });

  it("brings people in before site polish for a big audience", () => {
    const groups = tailoredChecklistGroups(ctx({ offer: "course", audience: "large" }));
    expect(groups.map((group) => group.name)).toEqual([
      "Get ready to sell",
      "Bring people in",
      "Make it yours",
    ]);
    // Every item is still there, once.
    expect([...checklistOrder(groups)].sort()).toEqual([...CHECKLIST_KEYS].sort());
  });

  it("finds the next step in the tailored order", () => {
    const order = checklistOrder(
      tailoredChecklistGroups(ctx({ offer: "course", audience: "large" })),
    );
    const entries = CHECKLIST_KEYS.map((key) => ({
      key,
      done: ["pay", "mail", "legal"].includes(key),
    }));
    expect(summarizeChecklist(entries).firstTodo).toBe("home");
    expect(summarizeChecklist(entries, order).firstTodo).toBe("learners");
  });
});

describe("Overview next step follows the tailored checklist", () => {
  const entries = CHECKLIST_KEYS.map((key) => ({
    key,
    done: ["pay", "mail", "legal", "home", "domain", "ai"].includes(key),
  }));

  it("words and orders the card for a course-only creator", () => {
    const next = overviewNextStep({
      checklistHidden: false,
      checklist: entries,
      draft: { offer: "course", profile: { sell: ["course"] } },
    });
    expect(next?.item.key).toBe("learners");
    expect(next?.item.title).toBe("Invite your first learners");
  });

  it("leads a lead-magnet creator with the welcome email", () => {
    const next = overviewNextStep({
      checklistHidden: false,
      checklist: entries,
      draft: { offer: "download", price: "free", download: { leadMagnet: true } },
    });
    expect(next?.item.key).toBe("welcome");
  });
});
