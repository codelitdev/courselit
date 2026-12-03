import type { createFormatter } from "use-intl/core";

type IncludesProducts = {
  includesAllProducts?: boolean | null;
  includedProducts?: string[] | null;
};

/** Whether a community plan gives the product: it includes every product, or lists it. */
export function planIncludesProduct(plan: IncludesProducts, productId: string): boolean {
  return Boolean(plan.includesAllProducts || plan.includedProducts?.includes(productId));
}

/**
 * The community plans that give access to a product: the plans that include
 * every product, and the plans that list it among their included products.
 */
export function communityPlansIncludingProduct<T extends IncludesProducts>(
  productId: string,
  plans: T[],
): T[] {
  return plans.filter((plan) => planIncludesProduct(plan, productId));
}

/** The words of the community access note, in one language. */
export type CommunityAccessText = {
  /** Every plan includes the product. */
  membership: (communityName: string) => string;
  /** Only the named plans include it. */
  plans: (communityName: string, planNames: string[]) => string;
};

/** English, for callers not yet translated (see `communityAccessTextFor`). */
export const ENGLISH_COMMUNITY_ACCESS_TEXT: CommunityAccessText = {
  membership: (communityName) => `Also included with a ${communityName} membership.`,
  plans: (communityName, names) => {
    const list =
      names.length === 1
        ? names[0]
        : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
    return `Also included in ${communityName} with the ${list} ${
      names.length === 1 ? "plan" : "plans"
    }.`;
  },
};

type AccessNoteTranslate = (
  key: "community.accessNote.membership" | "community.accessNote.plans",
  values: Record<string, string | number>,
) => string;

type ListFormat = Pick<ReturnType<typeof createFormatter>, "list">;

/**
 * Access note text from a translator and formatter over all messages:
 * `createLearnerTranslator(locale)` on the server, or `useTranslations()` with
 * `useFormatter()` in the browser.
 */
export function communityAccessTextFor(
  t: AccessNoteTranslate,
  format: ListFormat,
): CommunityAccessText {
  return {
    membership: (community) => t("community.accessNote.membership", { community }),
    plans: (community, names) =>
      t("community.accessNote.plans", {
        community,
        plans: format.list(names, { type: "disjunction" }),
        count: names.length,
      }),
  };
}

/**
 * One line telling a visitor the product also comes with the community, or
 * null when no community plan unlocks it. `including` are the plans that give
 * the product, out of the community's `plans`; when every plan gives it, any
 * membership does.
 */
export function communityAccessNote(
  communityName: string,
  including: Array<{ name: string }>,
  plans: Array<unknown>,
  text: CommunityAccessText = ENGLISH_COMMUNITY_ACCESS_TEXT,
): string | null {
  if (!including.length) return null;
  if (including.length === plans.length) return text.membership(communityName);
  return text.plans(
    communityName,
    including.map((plan) => plan.name),
  );
}
