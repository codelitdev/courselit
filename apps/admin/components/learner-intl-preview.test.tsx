import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { useTranslations } from "use-intl";
import { LearnerIntlPreview } from "./learner-intl-preview";

function BlockText() {
  const t = useTranslations("blocks");
  return <span>{t("buyNow")}</span>;
}

describe("LearnerIntlPreview", () => {
  test("gives page blocks the school's language", () => {
    const html = renderToStaticMarkup(
      <LearnerIntlPreview locale="pt-BR">
        <BlockText />
      </LearnerIntlPreview>,
    );
    expect(html).toContain("Comprar agora");
  });

  test("falls back to English for an unknown or missing language", () => {
    for (const locale of [undefined, "xx"]) {
      const html = renderToStaticMarkup(
        <LearnerIntlPreview locale={locale}>
          <BlockText />
        </LearnerIntlPreview>,
      );
      expect(html).toContain("Buy now");
    }
  });
});
