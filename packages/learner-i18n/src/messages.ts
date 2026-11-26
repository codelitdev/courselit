import { type LearnerLocale, resolveLearnerLocale } from "./locales.js";
import de from "./messages/de.json" with { type: "json" };
import en from "./messages/en.json" with { type: "json" };
import es from "./messages/es.json" with { type: "json" };
import fr from "./messages/fr.json" with { type: "json" };
import it from "./messages/it.json" with { type: "json" };
import ptBR from "./messages/pt-BR.json" with { type: "json" };

/** The English catalogue is the source: its shape is every catalogue's type. */
export type LearnerMessages = typeof en;
export type LearnerNamespace = keyof LearnerMessages;

type MessageTree = { [key: string]: string | MessageTree };

/** A fixed map: a stored value can never become a file path. */
const CATALOGUES: Record<LearnerLocale, MessageTree> = {
  en,
  es,
  fr,
  de,
  "pt-BR": ptBR,
  it,
};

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
        : (withEnglishFallback(en, CATALOGUES[locale]) as LearnerMessages);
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
  return CATALOGUES[locale];
}
