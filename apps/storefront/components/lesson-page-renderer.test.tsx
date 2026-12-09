import { describe, expect, test } from "bun:test";
import { lessonProfile } from "@courselit/lesson-content";
import { ContentRenderer } from "@frontlit/text-editor/renderer";
import type { LearnerLocale } from "@courselit/learner-i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { LearnerIntlTestProvider } from "./learner-intl-test-provider";
import { LESSON_BLOCK_RENDERERS, LessonPageRenderer } from "./lesson-page-renderer";
import { SchoolProvider } from "./school-context";
import type { LessonMedia } from "@/lib/lesson-page";

const quiz = {
  id: "qz_1",
  passingGrade: 70,
  questions: [
    {
      id: "q1",
      text: "Pick one",
      multiple: false,
      options: [
        { id: "o1", text: "Alpha" },
        { id: "o2", text: "Beta" },
      ],
    },
    {
      id: "q2",
      text: "Pick many",
      multiple: true,
      options: [
        { id: "o3", text: "Gamma" },
        { id: "o4", text: "Delta" },
      ],
    },
  ],
};
const text = (value: string) => ({
  type: "paragraph",
  content: [{ type: "text", text: value }],
});

function renderPage(
  content: Record<string, unknown>[],
  previewToken: string | null = null,
  locale: LearnerLocale = "en",
) {
  return renderToStaticMarkup(
    <LearnerIntlTestProvider locale={locale}>
      <SchoolProvider schoolId="sch_1">
        <LessonPageRenderer
          document={{ type: "doc", content }}
          productId="p1"
          lessonId="l1"
          previewToken={previewToken}
          onQuizChanged={() => undefined}
        />
      </SchoolProvider>
    </LearnerIntlTestProvider>,
  );
}

function renderBlocks(
  content: Record<string, unknown>[],
  media: Record<string, LessonMedia> = {},
  locale: LearnerLocale = "en",
) {
  return renderToStaticMarkup(
    <LearnerIntlTestProvider locale={locale}>
      <ContentRenderer
        profile={lessonProfile}
        json={{ type: "doc", content }}
        blocks={LESSON_BLOCK_RENDERERS}
        resolveMedia={(id) => media[id] ?? null}
      />
    </LearnerIntlTestProvider>,
  );
}

describe("LessonPageRenderer quiz", () => {
  test("draws the quiz where the author placed it", () => {
    const html = renderPage([
      text("Before"),
      { type: "quiz", attrs: quiz },
      text("After"),
    ]);
    const before = html.indexOf("Before");
    const quizAt = html.indexOf('data-lesson-quiz="qz_1"');
    const after = html.indexOf("After");
    expect(before).toBeGreaterThan(-1);
    expect(quizAt).toBeGreaterThan(before);
    expect(after).toBeGreaterThan(quizAt);
    expect(html).toContain("Submit answers");
  });

  test("uses single choice for one answer and checkboxes for several", () => {
    const html = renderPage([{ type: "quiz", attrs: quiz }]);
    expect(html.match(/role="radio"/g)?.length).toBe(2);
    expect(html.match(/role="checkbox"/g)?.length).toBe(2);
    expect(html).toContain("Choose all that apply.");
  });

  test("never draws a quiz that still carries answers (L1)", () => {
    const leaked = {
      ...quiz,
      questions: [
        { ...quiz.questions[0], options: [{ id: "o1", text: "Alpha", correct: true }] },
      ],
    };
    const html = renderPage([{ type: "quiz", attrs: leaked }]);
    expect(html).not.toContain("data-lesson-quiz");
    expect(html).not.toContain("Alpha");
  });

  test("can't be answered in a preview", () => {
    const html = renderPage([{ type: "quiz", attrs: quiz }], "token");
    expect(html).not.toContain("Submit answers");
    expect(html).toContain("Enrolled learners answer this quiz");
  });

  test("speaks the school's language", () => {
    const html = renderPage([{ type: "quiz", attrs: quiz }], null, "es");
    expect(html).toContain("Cuestionario");
    expect(html).toContain("Obtén 70 % o más para aprobar.");
    expect(html).toContain("Elige todas las que correspondan.");
    expect(html).toContain("Enviar respuestas");
    expect(html).not.toContain("Submit answers");
    // The author's questions and options are never translated.
    expect(html).toContain("Pick one");
    expect(html).toContain("Alpha");
  });
});

describe("lesson media and embed blocks", () => {
  test("render nothing until their media resolves", () => {
    const html = renderBlocks([
      { type: "image", attrs: { media: "m_img" } },
      { type: "video", attrs: { media: "m_vid" } },
      { type: "audio", attrs: { media: "m_aud" } },
      { type: "pdf", attrs: { media: "m_pdf" } },
      { type: "file", attrs: { media: "m_file" } },
    ]);
    expect(html).not.toMatch(/<(img|video|audio|object|a)\b/);
  });

  test("use the resolved URLs", () => {
    const html = renderBlocks(
      [
        { type: "image", attrs: { media: "m_img", alt: "Chart" } },
        { type: "video", attrs: { media: "m_vid", caption: "Walkthrough" } },
        { type: "audio", attrs: { media: "m_aud" } },
        { type: "pdf", attrs: { media: "m_pdf", title: "Notes" } },
        { type: "file", attrs: { media: "m_file", label: "Slides" } },
      ],
      {
        m_img: { url: "https://cdn.example/i.png" },
        m_vid: { url: "https://cdn.example/v.mp4" },
        m_aud: { url: "https://cdn.example/a.mp3" },
        m_pdf: { url: "https://cdn.example/n.pdf", name: "n.pdf" },
        m_file: { url: "https://cdn.example/s.key", name: "s.key" },
      },
    );
    expect(html).toContain('src="https://cdn.example/i.png"');
    expect(html).toContain('alt="Chart"');
    // The player picks HLS, the web MP4 or the original once it mounts.
    expect(html).toMatch(/<video[^>]*controls/);
    expect(html).toContain("Walkthrough");
    expect(html).toMatch(/<audio[^>]*src="https:\/\/cdn.example\/a.mp3"/);
    expect(html).toMatch(/<object[^>]*data="https:\/\/cdn.example\/n.pdf"/);
    expect(html).toContain("Open Notes");
    expect(html).toMatch(
      /<a[^>]*href="https:\/\/cdn.example\/s.key"[^>]*download="s.key"/,
    );
    expect(html).toContain("Slides");
  });

  test("play a video with MediaLit's poster and captions", () => {
    const html = renderBlocks([{ type: "video", attrs: { media: "m_vid" } }], {
      m_vid: {
        url: "https://cdn.example/v.mov",
        thumbnailUrl: "https://cdn.example/v.webp",
        derivatives: {
          hls: { status: "ready", url: "https://cdn.example/v/master.m3u8" },
          captions: {
            status: "ready",
            url: "https://cdn.example/v.vtt",
            language: "en",
          },
        },
      },
    });
    expect(html).toMatch(/<video[^>]*poster="https:\/\/cdn.example\/v.webp"/);
    // The captions file is on storage's origin, so the video reads it with CORS.
    expect(html).toMatch(/<video[^>]*crossorigin="anonymous"/i);
    expect(html).toMatch(
      /<track kind="captions" src="https:\/\/cdn.example\/v.vtt" srcLang="en" label="English"/i,
    );
  });

  test("show no captions track until captions are ready", () => {
    const html = renderBlocks([{ type: "video", attrs: { media: "m_vid" } }], {
      m_vid: {
        url: "https://cdn.example/v.mov",
        derivatives: { captions: { status: "processing" } },
      },
    });
    expect(html).toMatch(/<video\b/);
    expect(html).not.toContain("<track");
    expect(html).not.toMatch(/crossorigin/i);
  });

  test("label unnamed files in the school's language", () => {
    const html = renderBlocks(
      [
        { type: "pdf", attrs: { media: "m_pdf" } },
        { type: "file", attrs: { media: "m_file" } },
      ],
      {
        m_pdf: { url: "https://cdn.example/n.pdf" },
        m_file: { url: "https://cdn.example/s.key" },
      },
      "de",
    );
    expect(html).toContain("PDF öffnen");
    expect(html).toContain("Datei herunterladen");
  });

  test("show Unsplash images and YouTube/Vimeo players without a lookup", () => {
    const html = renderBlocks([
      { type: "image", attrs: { src: "https://images.unsplash.com/photo-1", alt: "" } },
      { type: "image", attrs: { src: "https://tracker.example/pixel.gif", alt: "" } },
      { type: "video", attrs: { provider: "youtube", videoId: "dQw4w9WgXcQ" } },
      { type: "video", attrs: { provider: "vimeo", videoId: "76979871" } },
    ]);
    expect(html).toContain('src="https://images.unsplash.com/photo-1"');
    expect(html).not.toContain("tracker.example");
    expect(html).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"');
    expect(html).toContain('src="https://player.vimeo.com/video/76979871"');
  });

  test("embed only in the sandboxed srcdoc frame (L3)", () => {
    const html = renderBlocks([
      { type: "embed", attrs: { code: "<script>alert(1)</script>", title: "Widget" } },
    ]);
    expect(html).toContain('sandbox="allow-scripts allow-popups allow-forms"');
    expect(html).not.toContain("allow-same-origin");
    expect(html).toContain("srcDoc=");
    expect(html).not.toMatch(/<script>alert/);
  });

  test("draw callouts as a themed note", () => {
    const html = renderBlocks([
      {
        type: "callout",
        attrs: { type: "tip", title: "Tip" },
        content: [text("Three tiers")],
      },
    ]);
    expect(html).toContain('role="note"');
    expect(html).toContain('data-type="tip"');
    expect(html).toContain("Three tiers");
  });

  test("live sessions render their frame on the server and the time only on the learner's device", () => {
    const attrs = {
      startsAt: "2027-01-12T15:00:00.000Z",
      duration: 60,
      url: "https://zoom.us/j/1",
    };
    const html = renderPage([{ type: "liveSession", attrs }], null, "fr");
    expect(html).toContain("data-live-session");
    expect(html).toContain("Session en direct");
    // The time and the link depend on the learner's clock and time zone.
    expect(html).not.toContain("2027");
    expect(html).not.toContain("zoom.us");
    // An incomplete block draws nothing.
    expect(
      renderPage([{ type: "liveSession", attrs: { ...attrs, startsAt: null } }]),
    ).not.toContain("data-live-session");
  });
});
