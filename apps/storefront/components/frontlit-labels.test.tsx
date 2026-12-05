import { describe, expect, test } from "bun:test";
import { getLearnerMessages, type LearnerLocale } from "@courselit/learner-i18n";
import { defaultMediaUploaderLabels } from "@frontlit/media-uploader";
import { defaultPageBuilderLabels } from "@frontlit/page-builder/components";
import { defaultTextEditorLabels } from "@frontlit/text-editor";
import { renderToStaticMarkup } from "react-dom/server";
import { createTranslator } from "use-intl";
import {
  buildMediaUploaderLabels,
  buildPageBuilderLabels,
  buildTextEditorLabels,
  useMediaUploaderLabels,
  usePageBuilderLabels,
  useTextEditorLabels,
} from "./frontlit-labels";
import { LearnerIntlTestProvider } from "./learner-intl-test-provider";

/** Renders `useHook` inside the learner provider and returns its value. */
function renderHookIn<T>(locale: LearnerLocale, useHook: () => T): T {
  let value: T | undefined;
  function Probe() {
    value = useHook();
    return null;
  }
  renderToStaticMarkup(
    <LearnerIntlTestProvider locale={locale}>
      <Probe />
    </LearnerIntlTestProvider>,
  );
  return value as T;
}

function editorTranslator(locale: LearnerLocale) {
  return createTranslator({
    locale,
    messages: getLearnerMessages(locale),
    namespace: "editor",
  }) as unknown as Parameters<typeof buildTextEditorLabels>[0];
}

/** Sample arguments for every function label, by key. */
const SAMPLE_ARGUMENTS: Record<string, unknown[][]> = {
  heading: [[1], [3]],
  servicesUsed: [["Google Analytics, Meta Pixel"]],
  wordCount: [[0], [1], [2], [1234]],
  readTime: [[1], [7]],
  headingDescription: [[1], [2], [3], [4], [5], [6], [7]],
  tableToolbar: [[{ row: 1, rows: 3, column: 2, columns: 4 }]],
  deleteRow: [[2]],
  deleteColumn: [[3]],
  codeTab: [[1]],
  description: [true, false].flatMap((library) =>
    [true, false].flatMap((unsplash) =>
      (["image", "file"] as const).map((kind) => [{ kind, library, unsplash }]),
    ),
  ),
  upTo: [["5 MB"]],
  uploading: [[0], [42], [100]],
  formatNotAccepted: [
    ["image/heic", ["image/png", "image/jpeg"]],
    ["", ["image/png"]],
    ["text/plain", []],
    ["", []],
  ],
  fileTooLarge: [["10 MB"]],
  videoThumbnailAlt: [["Intro"]],
};

function expectMatchesDefaults(
  translated: Record<string, unknown>,
  defaults: Record<string, unknown>,
) {
  expect(Object.keys(translated).sort()).toEqual(Object.keys(defaults).sort());
  for (const [key, english] of Object.entries(defaults)) {
    const value = translated[key];
    if (typeof english === "function") {
      expect(typeof value).toBe("function");
      const samples = SAMPLE_ARGUMENTS[key];
      expect(samples, `sample arguments for ${key}`).toBeDefined();
      for (const args of samples) {
        expect(`${key}: ${(value as (...a: unknown[]) => string)(...args)}`).toBe(
          `${key}: ${english(...args)}`,
        );
      }
    } else {
      expect(`${key}: ${value}`).toBe(`${key}: ${english}`);
    }
  }
}

describe("English labels equal the FrontLit defaults", () => {
  const t = editorTranslator("en");

  test("text editor", () => {
    expectMatchesDefaults(buildTextEditorLabels(t), defaultTextEditorLabels);
  });

  test("media uploader", () => {
    expectMatchesDefaults(buildMediaUploaderLabels(t), defaultMediaUploaderLabels);
  });

  test("page builder", () => {
    expectMatchesDefaults(buildPageBuilderLabels(t), defaultPageBuilderLabels);
  });
});

describe("label hooks", () => {
  test("useTextEditorLabels speaks German", () => {
    const labels = renderHookIn("de", useTextEditorLabels);
    expect(labels.bold).toBe("Fett");
    expect(labels.placeholder).toBe("Schreib etwas…");
    expect(labels.heading(2)).toBe("Überschrift 2");
    expect(labels.wordCount(1)).toBe("1 Wort");
    expect(labels.wordCount(1234)).toBe("1.234 Wörter");
    expect(labels.headingDescription(1)).toBe("Größte Überschrift");
    expect(labels.tableToolbar({ row: 1, rows: 2, column: 3, columns: 4 })).toBe(
      "Tabelle, Zeile 1 von 2, Spalte 3 von 4",
    );
  });

  test("useMediaUploaderLabels speaks French", () => {
    const labels = renderHookIn("fr", useMediaUploaderLabels);
    expect(labels.uploadImage).toBe("Importer l’image");
    expect(labels.upTo("5 Mo")).toBe("jusqu’à 5 Mo");
    expect(labels.description({ kind: "file", library: true, unsplash: false })).toBe(
      "Importez un nouveau fichier ou choisissez-en un dans votre médiathèque.",
    );
    expect(labels.formatNotAccepted("", [])).toBe(
      "Format de fichier non accepté (inconnu). Formats autorisés : tous les formats.",
    );
  });

  test("usePageBuilderLabels speaks Spanish", () => {
    const labels = renderHookIn("es", usePageBuilderLabels);
    expect(labels.close).toBe("Cerrar");
    expect(labels.videoThumbnailAlt("Intro")).toBe("Miniatura de Intro");
  });

  test("every language fills every label", () => {
    for (const locale of ["es", "fr", "de", "pt-BR", "it"] as const) {
      const labels = renderHookIn(locale, useTextEditorLabels);
      expect(labels.bold).not.toBe(defaultTextEditorLabels.bold);
      expect(labels.wordCount(2)).not.toContain("words");
    }
  });
});
