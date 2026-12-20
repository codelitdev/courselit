/**
 * Main's lesson types to the rewrite's (docs/lesson-pages.md, section 8):
 *
 * | Main              | New                                                         |
 * |-------------------|-------------------------------------------------------------|
 * | text              | page; main's Tiptap doc normalized to the lesson profile     |
 * | video, audio, pdf | page with one matching media block, plus a File block when   |
 * |                   | main marked it downloadable                                  |
 * | embed             | page with one Embed block (a bare YouTube or Vimeo URL, which |
 * |                   | main played as a video, becomes a Video block)               |
 * | quiz              | page with one Quiz block; IDs generated; pass mark carried   |
 * | file              | page with a File block in a course; `file` in a download     |
 * | scorm             | scorm                                                        |
 *
 * Media blocks start empty: main's media can't be referenced until MediaLit
 * media is imported (lessons with media are refused before this runs).
 */
import type { Quiz } from "@courselit/api-contract/quiz";
import { LESSON_IMAGE_HOSTS, lessonProfile } from "@courselit/lesson-content";
import {
  isAllowedImageUrl,
  isBase64Image,
  parseVideoUrl,
  validateContent,
} from "@frontlit/text-editor/blocks";
import { defaultProfile } from "@frontlit/text-editor/profiles";
import { parseV0ImageUrl, type V0Media } from "./v0-media.js";

type Json = Record<string, unknown>;
type Node = { type: string; attrs?: Json; content?: Node[]; marks?: Json[]; text?: string };

export type MainLessonType =
  | "text"
  | "video"
  | "audio"
  | "pdf"
  | "file"
  | "embed"
  | "quiz"
  | "scorm";

/** What the import changed while normalizing a lesson, for the run's report. */
export type LessonImportWarning =
  | "base64_image_dropped"
  | "external_image_linked"
  | "image_dropped"
  | "unknown_node_converted"
  | "heading_level_changed"
  | "content_flattened";

export type ImportedLesson = {
  type: "page" | "scorm" | "file";
  content: Json;
  warnings: LessonImportWarning[];
  /**
   * Images uploaded to v0's MediaLit. Their image blocks name each by its
   * MediaLit ID until the import catalogs it and puts the catalog ID there.
   */
  images: V0Media[];
};

/** Collects the v0 uploads a lesson's image blocks use. */
type ImageFound = (media: V0Media) => void;

const isRecord = (value: unknown): value is Json =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

const TEXT_NODES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "bulletList",
  "orderedList",
  "listItem",
  "codeBlock",
  "horizontalRule",
  "hardBreak",
  "table",
  "tableRow",
  "tableHeader",
  "tableCell",
]);

/** All text inside a node, blocks separated by newlines. */
function textOf(value: unknown): string {
  if (!isRecord(value)) return "";
  if (typeof value.text === "string") return value.text;
  if (!Array.isArray(value.content)) return "";
  const parts = value.content.map(textOf).filter(Boolean);
  return parts.join(value.type === "paragraph" ? "" : "\n");
}

const paragraph = (text: string, marks?: Json[]): Node =>
  text
    ? { type: "paragraph", content: [{ type: "text", text, ...(marks ? { marks } : {}) }] }
    : { type: "paragraph" };

/** Text with only the marks the lesson profile holds; links keep just their href. */
function normalizeText(node: Json): Node | null {
  if (typeof node.text !== "string" || !node.text) return null;
  const marks = (Array.isArray(node.marks) ? node.marks : [])
    .filter(isRecord)
    .filter((mark) => lessonProfile.marks.includes(mark.type as never))
    .map((mark) =>
      mark.type === "link" && isRecord(mark.attrs)
        ? { type: "link", attrs: { href: mark.attrs.href } }
        : { type: mark.type },
    );
  return { type: "text", text: node.text, ...(marks.length ? { marks } : {}) };
}

function normalizeNode(
  value: unknown,
  warn: (code: LessonImportWarning) => void,
  found?: ImageFound,
): Node[] {
  if (!isRecord(value) || typeof value.type !== "string") return [];
  const type = value.type;
  const children = (Array.isArray(value.content) ? value.content : []).flatMap((child) =>
    normalizeNode(child, warn, found),
  );
  if (type === "text") {
    const text = normalizeText(value);
    return text ? [text] : [];
  }
  if (type === "image") {
    const attrs = isRecord(value.attrs) ? value.attrs : {};
    const src = attrs.src;
    if (isBase64Image(src)) {
      warn("base64_image_dropped");
      return [];
    }
    const alt = typeof attrs.alt === "string" ? attrs.alt : "";
    const title = typeof attrs.title === "string" ? attrs.title : null;
    const uploaded = found ? parseV0ImageUrl(src, alt || title || "") : null;
    if (uploaded && found) {
      found(uploaded);
      return [{ type: "image", attrs: { media: uploaded.mediaLitId, src: null, alt, title } }];
    }
    if (isAllowedImageUrl(src, LESSON_IMAGE_HOSTS)) {
      return [
        {
          type: "image",
          attrs: {
            src,
            alt: typeof attrs.alt === "string" ? attrs.alt : "",
            title: typeof attrs.title === "string" ? attrs.title : null,
          },
        },
      ];
    }
    if (typeof src === "string" && /^https:\/\//i.test(src)) {
      warn("external_image_linked");
      const label = typeof attrs.alt === "string" && attrs.alt.trim() ? attrs.alt : "Image";
      return [paragraph(label, [{ type: "link", attrs: { href: src } }])];
    }
    warn("image_dropped");
    return [];
  }
  if (type === "heading") {
    const level = isRecord(value.attrs) ? Number(value.attrs.level) : 2;
    const allowed = lessonProfile.headingLevels as readonly number[];
    const next = allowed.includes(level) ? level : level < 2 ? 2 : 4;
    if (next !== level) warn("heading_level_changed");
    return [{ type, attrs: { level: next }, ...(children.length ? { content: children } : {}) }];
  }
  if (TEXT_NODES.has(type)) {
    const attrs = isRecord(value.attrs) ? value.attrs : undefined;
    return [
      {
        type,
        ...(attrs && type !== "paragraph" ? { attrs } : {}),
        ...(children.length ? { content: children } : {}),
      },
    ];
  }
  warn("unknown_node_converted");
  const text = textOf(value);
  return text ? [paragraph(text)] : [];
}

/**
 * Main's Tiptap document normalized to the lesson profile: unknown nodes
 * become paragraphs of their text, base64 images are dropped, images the
 * profile can't hold become links, headings move into 2–4, unknown marks go.
 * If the result still isn't a valid page, it is flattened to plain
 * paragraphs so no text is lost.
 */
export function normalizeMainDocument(
  input: unknown,
  warn: (code: LessonImportWarning) => void,
  found?: ImageFound,
): Node[] {
  if (!isRecord(input) || input.type !== "doc" || !Array.isArray(input.content)) return [];
  const images: V0Media[] = [];
  const blocks = input.content.flatMap((child) =>
    normalizeNode(child, warn, found && ((media) => images.push(media))),
  );
  const valid = validateContent(lessonProfile, { type: "doc", content: blocks });
  if (valid.content && !valid.diagnostics.some((item) => item.blocksSave)) {
    for (const media of images) found?.(media);
    return (valid.content.content ?? []) as Node[];
  }
  warn("content_flattened");
  return input.content
    .map(textOf)
    .flatMap((text) => text.split("\n"))
    .filter((line) => line.trim())
    .map((line) => paragraph(line));
}

/** v0's older editor named nodes in snake_case. */
const V0_NODE_NAMES: Record<string, string> = {
  code_block: "codeBlock",
  hard_break: "hardBreak",
  bullet_list: "bulletList",
  ordered_list: "orderedList",
  list_item: "listItem",
  horizontal_rule: "horizontalRule",
  // v0's code block held its code as text; 1.0's `codeMirror` wraps blocks.
  codeMirror: "codeBlock",
};

/** The attributes 1.0's editor reads; v0's editor added others (text
 * direction, list state, link targets) that it doesn't. */
const V0_NODE_ATTRS: Record<string, readonly string[]> = {
  heading: ["level"],
  codeBlock: ["language"],
  orderedList: ["start"],
  image: ["src", "alt", "title"],
};

function pick(attrs: unknown, keys: readonly string[] | undefined): Json | undefined {
  if (!keys || !isRecord(attrs)) return undefined;
  const kept = Object.fromEntries(
    keys.filter((key) => attrs[key] !== undefined && attrs[key] !== null && attrs[key] !== "").map((key) => [key, attrs[key]]),
  );
  return Object.keys(kept).length ? kept : undefined;
}

/** A v0 document with v0's node names and attributes made 1.0's. */
export function cleanMainNode(value: unknown): unknown {
  if (!isRecord(value) || typeof value.type !== "string") return value;
  const type = V0_NODE_NAMES[value.type] ?? value.type;
  let attrs = pick(value.attrs, V0_NODE_ATTRS[type]);
  if (type === "codeBlock") {
    // Code is plain text: line breaks become newlines, marks go.
    const code = codeText(value);
    return {
      type,
      ...(attrs ? { attrs } : {}),
      ...(code ? { content: [{ type: "text", text: code }] } : {}),
    };
  }
  if (type === "heading") {
    // Some v0 headings lost their level; they read as section headings.
    const level = Number(attrs?.level);
    attrs = { level: Number.isInteger(level) && level >= 1 && level <= 6 ? level : 2 };
  }
  const marks = Array.isArray(value.marks)
    ? value.marks.filter(isRecord).flatMap((mark) => {
        if (mark.type !== "link") return [{ type: mark.type }];
        // A link the editor wouldn't open stays as plain text.
        const href = isRecord(mark.attrs) ? mark.attrs.href : undefined;
        return typeof href === "string" && /^(https?:\/\/|mailto:)/i.test(href.trim())
          ? [{ type: "link", attrs: { href: href.trim() } }]
          : [];
      })
    : undefined;
  return {
    type,
    ...(attrs ? { attrs } : {}),
    ...(typeof value.text === "string" ? { text: value.text } : {}),
    ...(marks?.length ? { marks } : {}),
    ...(Array.isArray(value.content) ? { content: value.content.map(cleanMainNode) } : {}),
  };
}

/** A code block's code: line breaks become newlines, marks go. */
function codeText(node: Json): string {
  return (Array.isArray(node.content) ? node.content : [])
    .map((child) =>
      isRecord(child) && typeof child.text === "string"
        ? child.text
        : isRecord(child) && /^hard_?[bB]reak$/.test(String(child.type))
          ? "\n"
          : textOf(child),
    )
    .join("");
}

/** v0's older editor (snake_case nodes) kept each line of code as a
 * `code_block` of its own; adjacent ones become one, empty ones blank lines. */
function mergeOldCodeBlocks(doc: unknown): unknown {
  if (!isRecord(doc) || !Array.isArray(doc.content)) return doc;
  const content: unknown[] = [];
  for (const block of doc.content) {
    const previous = content.at(-1);
    if (isRecord(block) && block.type === "code_block" && isRecord(previous) && previous.type === "code_block") {
      const code = `${codeText(previous)}\n${codeText(block)}`;
      content[content.length - 1] = { type: "code_block", content: [{ type: "text", text: code }] };
      continue;
    }
    content.push(block);
  }
  return { ...doc, content };
}

/**
 * A v0 blog post's body (a course's `description`: a Tiptap document as a
 * JSON string, or plain text from older posts) for the blog editor, which
 * uses the editor's default profile. That profile holds v0's documents as
 * they are, images included; one it can't is normalized like a lesson.
 */
export function importMainBlogDocument(description: string): {
  content: Json;
  warnings: LessonImportWarning[];
} {
  const warnings: LessonImportWarning[] = [];
  const empty = { type: "doc", content: [] };
  if (!description.trim()) return { content: empty, warnings };
  let parsed: unknown;
  try {
    parsed = JSON.parse(description);
  } catch {
    const lines = description.split("\n").filter((line) => line.trim());
    return { content: { type: "doc", content: lines.map((line) => paragraph(line)) }, warnings };
  }
  parsed = cleanMainNode(mergeOldCodeBlocks(parsed));
  const valid = validateContent(defaultProfile, parsed as never);
  if (valid.content && !valid.diagnostics.some((item) => item.blocksSave)) {
    return { content: valid.content as Json, warnings };
  }
  const blocks = normalizeMainDocument(parsed, (code) => warnings.push(code));
  return { content: { type: "doc", content: blocks }, warnings: [...new Set(warnings)] };
}

/** Plain text of a document's first non-empty block, for an excerpt. */
export function firstText(content: Json): string {
  const blocks = Array.isArray(content.content) ? content.content : [];
  for (const block of blocks) {
    const text = textOf(block).replace(/\s+/g, " ").trim();
    if (text) return text;
  }
  return "";
}

/** A page, in canonical form; null when the lesson profile can't hold it. */
function page(
  content: Node[],
  warnings: LessonImportWarning[],
  images: V0Media[] = [],
): ImportedLesson | null {
  const valid = validateContent(lessonProfile, { type: "doc", content });
  if (!valid.content || valid.diagnostics.some((item) => item.blocksSave)) return null;
  return { type: "page", content: valid.content as Json, warnings: [...new Set(warnings)], images };
}

export function importMainLesson(input: {
  type: MainLessonType;
  content: Json;
  downloadable: boolean;
  productKind: "course" | "download";
  /** Main's quiz in the rewrite's shape (see `quizFromMainContent`). */
  quiz?: Quiz;
}): ImportedLesson | null {
  const warnings: LessonImportWarning[] = [];
  const warn = (code: LessonImportWarning) => warnings.push(code);
  const images: V0Media[] = [];
  const text = () => normalizeMainDocument(input.content, warn, (media) => images.push(media));
  switch (input.type) {
    case "scorm":
      return { type: "scorm", content: input.content, warnings, images };
    case "file":
      if (input.productKind === "download") return { type: "file", content: {}, warnings, images };
      return page([{ type: "file", attrs: { media: null, label: null } }, ...text()], warnings, images);
    case "text":
      const content = text();
      return page(content, warnings, images);
    case "quiz":
      return page(input.quiz ? [{ type: "quiz", attrs: input.quiz }] : [], warnings);
    case "embed": {
      const code = typeof input.content.value === "string" ? input.content.value : "";
      const hosted = parseVideoUrl(code.trim());
      if (hosted) {
        return page(
          [{ type: "video", attrs: { media: null, ...hosted, caption: null } }],
          warnings,
        );
      }
      return page([{ type: "embed", attrs: { code, title: null, height: null } }], warnings);
    }
    case "video":
    case "audio":
    case "pdf": {
      const block: Node = { type: input.type, attrs: { media: null } };
      const download: Node[] = input.downloadable
        ? [{ type: "file", attrs: { media: null, label: null } }]
        : [];
      return page([block, ...download, ...text()], warnings, images);
    }
  }
}
