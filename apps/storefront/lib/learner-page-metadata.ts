import type { LearnerTranslator } from "@courselit/learner-i18n";
import type { Metadata } from "next";
import { getStorefrontTranslator } from "./i18n";

/**
 * `generateMetadata` for a signed-in learner page: its own name in the
 * browser tab, in the school's language. The school's title is added by the
 * root layout. Without it, every learner page has the homepage's title.
 */
export function learnerPageMetadata(title: (t: LearnerTranslator["t"]) => string) {
  return async ({
    params,
  }: {
    params: Promise<{ schoolId: string }>;
  }): Promise<Metadata> => {
    const { schoolId } = await params;
    const { t } = await getStorefrontTranslator(schoolId);
    return { title: title(t) };
  };
}
