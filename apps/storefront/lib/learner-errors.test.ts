import { describe, expect, it } from "bun:test";
import { getLearnerMessages, type LearnerLocale } from "@courselit/learner-i18n";
import { createTranslator } from "use-intl";
import { learnerErrorMessage } from "./learner-errors";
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
