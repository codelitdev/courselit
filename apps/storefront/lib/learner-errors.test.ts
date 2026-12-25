import { describe, expect, it } from "bun:test";
import { getLearnerMessages, type LearnerLocale } from "@courselit/learner-i18n";
import { createTranslator } from "use-intl";
import { checkoutRefusal, learnerErrorMessage } from "./learner-errors";
import { RequestError } from "./request-json";

function errorsTranslator(locale: LearnerLocale) {
  return createTranslator({
    locale,
    messages: getLearnerMessages(locale),
    namespace: "errors",
  }) as unknown as Parameters<typeof learnerErrorMessage>[0];
}

describe("learnerErrorMessage", () => {
  it("translates a failed network request instead of showing the browser's English text", () => {
    const t = errorsTranslator("de");
    expect(learnerErrorMessage(t, new TypeError("Failed to fetch"))).toBe(
      "Der Server ist nicht erreichbar. Prüfe deine Verbindung und versuche es erneut.",
    );
  });

  it("never shows the API's English message", () => {
    const t = errorsTranslator("es");
    const error = new RequestError("Too many requests", 429, { code: "rate_limited" });
    expect(learnerErrorMessage(t, error)).toBe(
      "Demasiados intentos. Espera un momento e inténtalo de nuevo.",
    );
    expect(learnerErrorMessage(t, new RequestError("Boom", 500), "Fallback")).toBe("Fallback");
  });

  it("shows the storefront's own translated errors as they are", () => {
    const t = errorsTranslator("fr");
    expect(learnerErrorMessage(t, new Error("Code invalide"))).toBe("Code invalide");
    expect(learnerErrorMessage(t, "nope")).toBe("Une erreur s’est produite. Veuillez réessayer.");
  });
});

describe("a read-only school (#1286)", () => {
  const body = {
    code: "forbidden",
    message: "The requested action is not permitted.",
    details: { reason: "school_read_only" },
  };

  it("says so in every language, instead of 'no access'", () => {
    for (const locale of ["en", "es", "fr", "de", "pt-BR", "it"] as const) {
      const t = errorsTranslator(locale);
      const message = learnerErrorMessage(t, checkoutRefusal(403, body, "Failed"));
      expect(message).toBe(t("reasons.school_read_only"));
      expect(message).not.toBe(t("codes.forbidden"));
    }
  });

  it("keeps the screen's own message for other refusals", () => {
    const t = errorsTranslator("en");
    const other = { code: "conflict", details: { reason: "plan_archived" } };
    expect(learnerErrorMessage(t, checkoutRefusal(409, other, "Unable to start checkout."))).toBe(
      "Unable to start checkout.",
    );
    expect(learnerErrorMessage(t, checkoutRefusal(502, null, "Unable to start checkout."))).toBe(
      "Unable to start checkout.",
    );
  });
});
