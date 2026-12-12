"use client";

import { type KeyboardEvent, useRef } from "react";
import { Textarea } from "@/components/ui/codelit/textarea";
import { isTitleEnter, singleLineTitle } from "@/lib/single-line-title";

type WritingEditorDocumentHeaderProps = {
  title: string;
  onTitleChange: (value: string) => void;
  titlePlaceholder?: string;
  /** Shown only with `onDescriptionChange`. */
  description?: string;
  onDescriptionChange?: (value: string) => void;
  titleError?: string | null;
};

export function WritingEditorDocumentHeader({
  title,
  onTitleChange,
  titlePlaceholder = "Blog title",
  description = "",
  onDescriptionChange,
  titleError,
}: WritingEditorDocumentHeaderProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);

  // Enter leaves the title for the body, as in other writing tools: the
  // description when there is one, otherwise the editor below the header.
  function onTitleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!isTitleEnter(event.nativeEvent)) return;
    event.preventDefault();
    if (descriptionRef.current) {
      descriptionRef.current.focus();
      return;
    }
    let scope = rootRef.current?.parentElement ?? null;
    while (scope) {
      const body = scope.querySelector<HTMLElement>('[contenteditable="true"]');
      if (body) {
        body.focus();
        return;
      }
      scope = scope.parentElement;
    }
  }

  return (
    <div ref={rootRef} className="px-6 pb-7 pt-12 sm:px-10">
      <Textarea
        value={title}
        onChange={(event) => onTitleChange(singleLineTitle(event.target.value))}
        onKeyDown={onTitleKeyDown}
        placeholder={titlePlaceholder}
        aria-label={titlePlaceholder}
        aria-invalid={Boolean(titleError)}
        aria-describedby={titleError ? "writing-editor-title-error" : undefined}
        rows={1}
        className="min-h-0 resize-none overflow-hidden border-0 bg-transparent px-0 py-0 text-3xl font-bold leading-tight tracking-tight shadow-none [field-sizing:content] focus-visible:border-transparent focus-visible:shadow-none lg:text-4xl"
      />
      {titleError ? (
        <p
          id="writing-editor-title-error"
          role="alert"
          className="mt-2 text-sm text-destructive"
        >
          {titleError}
        </p>
      ) : null}
      {onDescriptionChange ? (
        <Textarea
          ref={descriptionRef}
          value={description}
          onChange={(event) => onDescriptionChange(event.target.value)}
          placeholder="Add a short description…"
          rows={2}
          className="mt-4 min-h-0 resize-none border-0 bg-transparent px-0 py-0 text-lg leading-relaxed text-muted-foreground shadow-none focus-visible:border-transparent focus-visible:shadow-none"
        />
      ) : null}
    </div>
  );
}
