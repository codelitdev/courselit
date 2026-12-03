import { describe, expect, test } from "bun:test";
import {
  flattenMessages,
  messageShape,
  translationProblem,
} from "./catalogue-checks.ts";
import { listNamespaces } from "../scripts/generate-catalogues.ts";
import { NAMESPACES } from "./catalogues.ts";
import { LEARNER_LOCALES } from "./locales.ts";
import { getRawCatalogue } from "./messages.ts";

/** Markup a message may contain; renderers map each tag to safe output. */
const ALLOWED_TAGS = new Set(["b", "link"]);

const english = flattenMessages(getRawCatalogue("en"));

describe("catalogue files", () => {
  test("catalogues.ts imports every namespace file", () => {
    // Added a namespace? Run `bun run --filter @courselit/learner-i18n i18n:catalogues`.
    expect<string[]>([...NAMESPACES]).toEqual(listNamespaces());
  });
});

describe("English catalogue", () => {
  test("every message is valid ICU and uses only allowed tags", () => {
    for (const [key, message] of english) {
      const shape = messageShape(message);
      const disallowed = shape.tags.filter((tag) => !ALLOWED_TAGS.has(tag));
      expect({ key, disallowed }).toEqual({ key, disallowed: [] });
    }
  });
});

describe.each(LEARNER_LOCALES.filter((locale) => locale !== "en"))(
  "%s catalogue",
  (locale) => {
    const translated = flattenMessages(getRawCatalogue(locale));

    test("has exactly the English keys", () => {
      const missing = [...english.keys()].filter((key) => !translated.has(key));
      const extra = [...translated.keys()].filter((key) => !english.has(key));
      // Missing keys: run `bun run --filter @courselit/learner-i18n i18n:draft`.
      expect({ missing, extra }).toEqual({ missing: [], extra: [] });
    });

    test("every message parses and keeps the English arguments and tags", () => {
      const problems = [...translated]
        .filter(([key]) => english.has(key))
        .map(([key, message]) => [key, translationProblem(english.get(key)!, message)])
        .filter(([, problem]) => problem !== null);
      expect(problems).toEqual([]);
    });
  },
);
