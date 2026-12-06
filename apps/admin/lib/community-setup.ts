/**
 * Whether the community screen shows the community itself or the "Start your
 * community" introduction.
 */

type StoredCommunity = {
  enabled: boolean;
  description: string;
  banner: string;
};

/** Whether stored community text (rich-text JSON or plain text) has any words. */
export function hasCommunityText(value: string | null | undefined): boolean {
  const text = String(value ?? "").trim();
  if (!text) return false;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object") {
      const walk = (node: unknown): boolean => {
        if (!node || typeof node !== "object") return false;
        const { text: leaf, content } = node as { text?: unknown; content?: unknown };
        if (typeof leaf === "string" && leaf.trim()) return true;
        return Array.isArray(content) && content.some(walk);
      };
      return walk(parsed);
    }
  } catch {
    // Plain text.
  }
  return true;
}

/**
 * A community is set up once it is live, has a plan to join through, or the
 * creator has written its description or welcome message (as onboarding does
 * for a paid community that waits on payments). A school's untouched
 * community has none of these.
 */
export function isCommunitySetUp(
  community: StoredCommunity,
  plans: Array<{ status: string }>,
): boolean {
  if (community.enabled) return true;
  if (plans.some((plan) => plan.status === "active")) return true;
  return hasCommunityText(community.description) || hasCommunityText(community.banner);
}
