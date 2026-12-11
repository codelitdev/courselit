import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { getLearnerMessages } from "@courselit/learner-i18n";
import { createTranslator } from "use-intl/core";
import { CourseSpaceDiscussion } from "../course-space-discussion";
import { LearnerIntlTestProvider } from "../learner-intl-test-provider";
import { leaveCommunityDescription } from "./learner-community-membership";
import { CommentsLockedNotice } from "./learner-member-moderation";
import { LearnerPostAttachments } from "./learner-post-attachments";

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
        <LearnerPostAttachments
          files={[
            { id: "f1", type: "pdf", url: "https://x.test/a.pdf", thumbnailUrl: null, name: "guía.pdf" },
          ]}
          gifUrls={["https://media.giphy.com/a.gif"]}
          videoUrls={["https://www.youtube.com/embed/abc"]}
          onRemoveFile={() => {}}
          onRemoveGif={() => {}}
          onRemoveVideo={() => {}}
        />
      </LearnerIntlTestProvider>,
    );
    expect(html).toContain('aria-label="Archivos adjuntos"');
    expect(html).toContain('aria-label="Quitar guía.pdf"');
    expect(html).toContain('title="Video de YouTube"');
    expect(html).toContain('aria-label="Quitar video de YouTube"');
    expect(html).toContain('aria-label="Quitar GIF"');
  });

  test("a post with comments turned off says so in French", () => {
    const english = renderToStaticMarkup(
      <LearnerIntlTestProvider>
        <CommentsLockedNotice />
      </LearnerIntlTestProvider>,
    );
    expect(english).toContain("Comments are turned off");
    const french = renderToStaticMarkup(
      <LearnerIntlTestProvider locale="fr">
        <CommentsLockedNotice />
      </LearnerIntlTestProvider>,
    );
    expect(french).toContain("Les commentaires sont désactivés");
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
        billing: {
          kind: "subscription",
          planName: "Mensile",
          currentPeriodEnd: "2026-04-10T00:00:00.000Z",
          accessEndsAt: null,
        },
      },
      t,
      () => "10 aprile 2026",
    );
    expect(description).toContain("Il tuo abbonamento verrà annullato");
    expect(description).toContain("Mantieni l'accesso a Makers");
    expect(description).toContain("fino al 10 aprile 2026");
  });
});
