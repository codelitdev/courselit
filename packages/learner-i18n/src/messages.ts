import type {} from "use-intl";
import { CATALOGUES } from "./catalogues.ts";
import { type LearnerLocale, resolveLearnerLocale } from "./locales.ts";

/** The English catalogue is the source: its shape is every catalogue's type. */
export type LearnerMessages = (typeof CATALOGUES)["en"];
export type LearnerNamespace = keyof LearnerMessages;

type MessageTree = { [key: string]: string | MessageTree };

const en: LearnerMessages = CATALOGUES.en;

/**
 * `messages` laid over English, key by key, so a key missing from a
 * translation shows English instead of the key's name. CI keeps catalogues
 * complete; this only covers a translation that lags behind at runtime.
 */
export function withEnglishFallback(
  english: MessageTree,
  messages: MessageTree | undefined,
): MessageTree {
  const merged: MessageTree = {};
  for (const [key, source] of Object.entries(english)) {
    const translated = messages?.[key];
    if (typeof source === "string") {
      merged[key] = typeof translated === "string" ? translated : source;
    } else {
      merged[key] = withEnglishFallback(
        source,
        typeof translated === "object" ? translated : undefined,
      );
    }
  }
  return merged;
}

const resolved = new Map<LearnerLocale, LearnerMessages>();

/** Every message for a locale (any value; see `resolveLearnerLocale`). */
export function getLearnerMessages(value: unknown): LearnerMessages {
  const locale = resolveLearnerLocale(value);
  let messages = resolved.get(locale);
  if (!messages) {
    messages =
      locale === "en"
        ? en
        : (withEnglishFallback(en, CATALOGUES[locale] as MessageTree) as LearnerMessages);
    resolved.set(locale, messages);
  }
  return messages;
}

/** Only the given namespaces, for sending to the browser. */
export function pickLearnerNamespaces<const N extends LearnerNamespace>(
  messages: LearnerMessages,
  namespaces: readonly N[],
): Pick<LearnerMessages, N> {
  const picked = {} as Pick<LearnerMessages, N>;
  for (const namespace of namespaces) picked[namespace] = messages[namespace];
  return picked;
}

/** The raw catalogue of one locale, without the English fallback (for checks). */
export function getRawCatalogue(locale: LearnerLocale): MessageTree {
  return CATALOGUES[locale] as MessageTree;
}

// Types `useTranslations` / `createTranslator` keys in every app that imports
// this package: a misspelt or missing key fails typecheck.
declare module "use-intl" {
  interface AppConfig {
    Locale: LearnerLocale;
    Messages: LearnerMessages;
  }
}
