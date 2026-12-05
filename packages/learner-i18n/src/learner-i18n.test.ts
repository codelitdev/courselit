import { describe, expect, test } from "bun:test";
import { translationProblem } from "./catalogue-checks.ts";
import { ogLocaleFor, resolveLearnerLocale } from "./locales.ts";
import {
  getLearnerMessages,
  pickLearnerNamespaces,
  withEnglishFallback,
} from "./messages.ts";
import { createLearnerTranslator } from "./translator.ts";
import { defaultContentName } from "./default-content.ts";

describe("ogLocaleFor", () => {
  test("gives the Open Graph locale for each language, English for anything else", () => {
    expect(ogLocaleFor("pt-BR")).toBe("pt_BR");
    expect(ogLocaleFor("de")).toBe("de_DE");
    expect(ogLocaleFor("es-MX")).toBe("es_LA");
    expect(ogLocaleFor(undefined)).toBe("en_US");
    expect(ogLocaleFor("hi")).toBe("en_US");
  });
});

describe("resolveLearnerLocale", () => {
  test.each([
    ["en", "en"],
    ["es", "es"],
    ["pt-BR", "pt-BR"],
    ["pt-br", "pt-BR"],
    ["pt_BR", "pt-BR"],
    [" de ", "de"],
  ])("keeps a supported code: %p", (value, expected) => {
    expect<string>(resolveLearnerLocale(value)).toBe(expected);
  });

  test.each([
    ["pt", "pt-BR"],
    ["pt-PT", "pt-BR"],
    ["es-MX", "es"],
    ["en-US", "en"],
    ["fr-CA", "fr"],
  ])("maps another region of a supported language: %p", (value, expected) => {
    expect<string>(resolveLearnerLocale(value)).toBe(expected);
  });

  test.each([
    ["hi"],
    ["ja-JP"],
    [""],
    ["   "],
    ["../../etc/passwd"],
    [null],
    [undefined],
    [42],
  ])("falls back to English for %p", (value) => {
    expect(resolveLearnerLocale(value)).toBe("en");
  });
});

describe("messages", () => {
  test("a missing translation shows English, not the key", () => {
    const merged = withEnglishFallback(
      { common: { close: "Close", save: "Save" } },
      { common: { close: "Cerrar" } },
    );
    expect(merged).toEqual({ common: { close: "Cerrar", save: "Save" } });
  });

  test("an unsupported locale gets the English messages", () => {
    expect(getLearnerMessages("hi")).toBe(getLearnerMessages("en"));
  });

  test("picks only the requested namespaces", () => {
    const picked = pickLearnerNamespaces(getLearnerMessages("es"), ["errors"]);
    expect(Object.keys(picked)).toEqual(["errors"]);
  });
});

describe("createLearnerTranslator", () => {
  test("translates and resolves the locale", () => {
    const { locale, t } = createLearnerTranslator("pt");
    expect(locale).toBe("pt-BR");
    expect(t("common.signIn")).toBe("Entrar");
  });

  test("uses each language's plural rules", () => {
    expect(createLearnerTranslator("en").t("common.lessonCount", { count: 0 })).toBe(
      "0 lessons",
    );
    // French treats 0 as singular.
    expect(createLearnerTranslator("fr").t("common.lessonCount", { count: 0 })).toBe(
      "0 leçon",
    );
    expect(createLearnerTranslator("de").t("common.lessonCount", { count: 3 })).toBe(
      "3 Lektionen",
    );
  });

  test("formats numbers and dates for the language", () => {
    const de = createLearnerTranslator("de").format;
    expect(de.number(1234.5, { style: "currency", currency: "EUR" })).toBe(
      "1.234,50\u00a0€",
    );
    const pt = createLearnerTranslator("pt-BR").format;
    expect(pt.dateTime(new Date(Date.UTC(2026, 0, 15)), { dateStyle: "long" })).toBe(
      "15 de janeiro de 2026",
    );
  });
});

describe("translationProblem", () => {
  test("accepts a translation with the same arguments", () => {
    expect(
      translationProblem(
        "{count, plural, one {# lesson} other {# lessons}}",
        "{count, plural, one {# lección} other {# lecciones}}",
      ),
    ).toBeNull();
  });

  test("rejects invalid ICU", () => {
    expect(translationProblem("Hello {name}", "Hola {name")).toStartWith(
      "not valid ICU",
    );
  });

  test("rejects renamed or missing arguments", () => {
    expect(translationProblem("Hello {name}", "Hola {nombre}")).toContain("arguments");
    expect(translationProblem("Hello {name}", "Hola")).toContain("arguments");
  });

  test("rejects changed tags", () => {
    expect(translationProblem("Read <link>terms</link>", "Lee los términos")).toContain(
      "tags",
    );
  });
});

describe("defaultContentName", () => {
  test("names the content CourseLit creates in the school's language", () => {
    expect(defaultContentName("de", "freePlan")).toBe("Kostenlos");
    expect(defaultContentName("fr", "gettingStarted")).toBe("Pour commencer");
    expect(defaultContentName("pt-BR", "firstLesson")).toBe("Primeira aula");
    expect(defaultContentName("it", "firstSection")).toBe("Prima sezione");
    expect(defaultContentName(undefined, "freePlan")).toBe("Free");
  });
});
