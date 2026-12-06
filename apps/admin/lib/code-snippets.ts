import type {
  CodeSnippet,
  CodeSnippetInput,
  CookieCategory,
} from "@courselit/api-contract";
import { CODE_SNIPPET_LIMITS } from "@frontlit/page-builder/consent/core";

/**
 * The "Code snippets" list on the Code Injection settings: the add/edit
 * dialog's form, its validation, and the list sent to the API after each
 * change (an update replaces the whole list, in order).
 */

export const LOCATION_LABELS: Record<CodeSnippet["location"], string> = {
  head: "Head",
  body: "Body",
};

export const LOCATION_OPTIONS: ReadonlyArray<{
  value: CodeSnippet["location"];
  label: string;
  description: string;
}> = [
  {
    value: "head",
    label: "Head",
    description: "Added to the end of <head>. Most analytics and pixel tags go here.",
  },
  {
    value: "body",
    label: "Body",
    description: "Added to the end of <body>. Use it for chat widgets and embeds.",
  },
];

/** The cookie categories a snippet can wait for, each with a one-line explanation. */
export const SNIPPET_CATEGORY_OPTIONS: ReadonlyArray<{
  value: CookieCategory;
  label: string;
  description: string;
}> = [
  {
    value: "necessary",
    label: "Necessary",
    description:
      "Runs at once, without asking. Only for code your site can't work without.",
  },
  {
    value: "preferences",
    label: "Preferences",
    description:
      "Runs after a visitor accepts preference cookies, like chat or language.",
  },
  {
    value: "analytics",
    label: "Analytics",
    description:
      "Runs after a visitor accepts analytics cookies, like visitor statistics.",
  },
  {
    value: "marketing",
    label: "Marketing",
    description: "Runs after a visitor accepts marketing cookies, like ad pixels.",
  },
];

/** The dialog's fields. `category` is empty until the owner picks one. */
export type SnippetDraft = {
  name: string;
  code: string;
  location: CodeSnippet["location"];
  category: CookieCategory | "";
};

export const EMPTY_SNIPPET_DRAFT: SnippetDraft = {
  name: "",
  code: "",
  location: "head",
  category: "",
};

export function draftFromSnippet(snippet: CodeSnippet): SnippetDraft {
  return {
    name: snippet.name,
    code: snippet.code,
    location: snippet.location,
    category: snippet.category,
  };
}

export type SnippetDraftErrors = Partial<Record<"name" | "code" | "category", string>>;

/** What is wrong with the dialog's fields, by field; empty when it can be saved. */
export function snippetDraftErrors(draft: SnippetDraft): SnippetDraftErrors {
  const errors: SnippetDraftErrors = {};
  const name = draft.name.trim();
  if (!name) errors.name = "Enter a name.";
  else if (name.length > CODE_SNIPPET_LIMITS.maxNameLength)
    errors.name = `Use at most ${CODE_SNIPPET_LIMITS.maxNameLength} characters.`;
  if (!draft.code.trim()) errors.code = "Paste the code to add.";
  else if (draft.code.length > CODE_SNIPPET_LIMITS.maxCodeLength)
    errors.code = `Use at most ${CODE_SNIPPET_LIMITS.maxCodeLength.toLocaleString("en-US")} characters.`;
  if (!draft.category) errors.category = "Choose a cookie category.";
  return errors;
}

/** Whether another snippet can be added. */
export function canAddSnippet(snippets: readonly CodeSnippet[]): boolean {
  return snippets.length < CODE_SNIPPET_LIMITS.maxSnippets;
}

/**
 * The list with the dialog's snippet saved: the snippet with `editingId`
 * replaced in place, or a new one (without an id, so the API assigns one)
 * added at the end. Null while the draft has errors.
 */
export function withSnippetSaved(
  snippets: readonly CodeSnippet[],
  draft: SnippetDraft,
  editingId: string | null,
): CodeSnippetInput[] | null {
  if (Object.keys(snippetDraftErrors(draft)).length > 0 || !draft.category) {
    return null;
  }
  const saved = {
    name: draft.name.trim(),
    code: draft.code,
    location: draft.location,
    category: draft.category,
  };
  if (editingId && snippets.some((snippet) => snippet.id === editingId)) {
    return snippets.map((snippet) =>
      snippet.id === editingId ? { id: snippet.id, ...saved } : snippet,
    );
  }
  return [...snippets, saved];
}

/** The list without the snippet `id`. */
export function withSnippetRemoved(
  snippets: readonly CodeSnippet[],
  id: string,
): CodeSnippet[] {
  return snippets.filter((snippet) => snippet.id !== id);
}
