import { getLearnerMessages } from "@courselit/learner-i18n";
import { createTranslator, useLocale, useTranslations } from "use-intl";

/**
 * The words blocks add at runtime (`blocks` namespace) and the language whose
 * number format prices use. Blocks render inside the host's use-intl provider
 * (the storefront's school language, or the admin's preview language).
 */
export type BlocksText = {
  t: ReturnType<typeof useTranslations<"blocks">>;
  locale: string;
};

/** In a block component: text in the provider's language. */
export function useBlocksText(): BlocksText {
  return { t: useTranslations("blocks"), locale: useLocale() };
}

let english: BlocksText | undefined;

/** English text, for code outside React (Markdown for agents) and defaults. */
export function englishBlocksText(): BlocksText {
  english ??= {
    locale: "en",
    t: createTranslator({
      locale: "en",
      messages: getLearnerMessages("en"),
      namespace: "blocks",
    }),
  };
  return english;
}
