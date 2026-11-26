import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { getLearnerMessages } from "@courselit/learner-i18n";
import { createTranslator } from "use-intl/core";
import { CourseSpaceDiscussion } from "../course-space-discussion";
import { LearnerIntlTestProvider } from "../learner-intl-test-provider";
import { leaveCommunityDescription } from "./learner-community-membership";
import { LearnerPostGifs } from "./learner-gif-picker";
import { LearnerPostVideos } from "./learner-youtube-picker";

describe("community in the school's language", () => {
  test("course discussion preview says who can see it", () => {
    const english = renderToStaticMarkup(
      <LearnerIntlTestProvider>
        <CourseSpaceDiscussion spaceId="spc_1" previewToken="preview" />
      </LearnerIntlTestProvider>,
    );
    expect(english).toContain(
      "Discussion space content is available to enrolled learners.",
    );

    const german = renderToStaticMarkup(
      <LearnerIntlTestProvider locale="de">
        <CourseSpaceDiscussion spaceId="spc_1" previewToken="preview" />
      </LearnerIntlTestProvider>,
    );
    expect(german).toContain(
      "Die Inhalte dieses Diskussionsbereichs sind nur für eingeschriebene Teilnehmende sichtbar.",
    );
  });

  test("post attachments are labelled in Spanish", () => {
    const html = renderToStaticMarkup(
      <LearnerIntlTestProvider locale="es">
        <LearnerPostVideos
          urls={["https://www.youtube.com/embed/abc"]}
          onRemove={() => {}}
        />
        <LearnerPostGifs urls={["https://media.giphy.com/a.gif"]} onRemove={() => {}} />
      </LearnerIntlTestProvider>,
    );
    expect(html).toContain('aria-label="Videos de YouTube"');
    expect(html).toContain('aria-label="Quitar video de YouTube"');
    expect(html).toContain('aria-label="Quitar GIF"');
  });

  test("leaving a paid community warns about billing in Italian", () => {
    const t = createTranslator({
      locale: "it",
      messages: getLearnerMessages("it"),
      namespace: "community",
    });
    const description = leaveCommunityDescription(
      {
        name: "Makers",
        billing: { kind: "subscription" },
      } as Parameters<typeof leaveCommunityDescription>[0],
      t,
    );
    expect(description).toContain("Perderai subito l'accesso a Makers");
    expect(description).toContain("Il tuo abbonamento verrà annullato");
  });
});
