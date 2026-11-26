"use client";

import type { MediaUploaderLabels } from "@frontlit/media-uploader";
import type { PageBuilderLabels } from "@frontlit/page-builder/components";
import type { TextEditorLabels } from "@frontlit/text-editor";

/**
 * Translated labels for the FrontLit components learners see, in the school's
 * language. Pass them as `labels` to `Editor`, `TextRenderer`,
 * `ContentRenderer`, `MediaUploadDialog` / `ImageUploadDialog`; the page
 * builder's labels are set once by `PageBuilderLabelsProvider` in the
 * storefront theme.
 *
 * Placeholder: returns `undefined` (English) until the `editor` namespace is
 * filled in. Call sites can use these now.
 */
export function useTextEditorLabels(): Partial<TextEditorLabels> | undefined {
  return undefined;
}

export function useMediaUploaderLabels(): Partial<MediaUploaderLabels> | undefined {
  return undefined;
}

export function usePageBuilderLabels(): Partial<PageBuilderLabels> | undefined {
  return undefined;
}
