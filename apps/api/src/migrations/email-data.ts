/**
 * A v0 school's email marketing data, moved into its SendLit team.
 *
 * The import works out the whole plan in its transaction: email templates,
 * user segments, broadcasts and sequences with their emails, and the tags on
 * people. It translates v0's email documents, triggers and audience filters
 * into SendLit's formats and maps v0's IDs to 1.0's. With `apply` it then
 * queues one `import_sendlit_email_data` job, which creates the data once the
 * school's SendLit team is ready (see `email-data-job.ts`).
 *
 * Nothing sends. SendLit starts a broadcast or sequence only with the team's
 * mailing address set, which a moved school doesn't have yet, and has no way
 * to mark a broadcast as already sent, so everything arrives as a draft:
 * - a broadcast v0 sent keeps its subject and is reported (`broadcast_sent_kept_as_draft`);
 * - a sequence or broadcast that was live on v0 waits to be started (`sequence_not_started`).
 *
 * Delivery history, open and click events and v0's own trigger index
 * (`rules`, rebuilt by SendLit from each sequence's trigger) stay in the
 * archive.
 */
import { uuidv7, type Clock } from "@codelitdev/platform";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { ContactFilter, ContactFilterSet } from "@courselit/api-contract";
import type { AppDb } from "../types.js";
import * as schema from "../db/schema/index.js";
import { toSendLitFilter } from "../contact-filters.js";
import { toSendLitTrigger } from "../mail-triggers.js";
import type { SendLitSegmentFilter } from "../sendlit-client.js";
import { mappedInSchool } from "./scope.js";

const SOURCE_SYSTEM = "courselit-mongo";

export const EMAIL_COLLECTIONS = {
  templates: "emailtemplates",
  segments: "usersegments",
  sequences: "sequences",
  rules: "rules",
} as const;

/** The job that creates a moved school's email data in SendLit. */
export const EMAIL_IMPORT_JOB = "import_sendlit_email_data";

type JsonRecord = Record<string, unknown>;

/** An email document in SendLit's write format. */
export type EmailContent = {
  style: JsonRecord;
  meta: JsonRecord;
  content: Array<{ blockType: string; settings: JsonRecord; id?: string }>;
};

export type PlannedEmail = {
  sourceId: string;
  subject: string;
  content: EmailContent;
  delayInMillis: number;
  published: boolean;
  action: { actionType: "tag:add" | "tag:remove"; actionData: JsonRecord } | null;
};

export type PlannedSequence = {
  sourceId: string;
  type: "broadcast" | "sequence";
  title: string;
  trigger: { triggerType: string; triggerData?: string; triggerFilter?: unknown } | null;
  filter: SendLitSegmentFilter;
  excludeFilter: SendLitSegmentFilter | null;
  emails: PlannedEmail[];
};

export type EmailImportPlan = {
  templates: Array<{ sourceId: string; title: string; content: EmailContent }>;
  segments: Array<{ sourceId: string; name: string; filter: SendLitSegmentFilter }>;
  sequences: PlannedSequence[];
  /** Tags on people, by their 1.0 school account. */
  tags: Array<{ schoolAccountId: string; tags: string[] }>;
};

export type EmailImportPayload = { runId: string; sourceSystem: string; plan: EmailImportPlan };

export type EmailDataWarningCode =
  | "broadcast_sent_kept_as_draft"
  | "sequence_not_started"
  | "filter_condition_dropped"
  | "trigger_not_moved"
  | "email_block_dropped";

export type EmailDataRejection = {
  sourceCollection: string;
  sourceId: string | null;
  code: "invalid_record" | "invalid_content" | "duplicate_source_id";
  details: Record<string, string | number | boolean | null>;
};

export type EmailDataResult = {
  counts: {
    seen: number;
    ready: number;
    rejected: number;
    templates: number;
    segments: number;
    broadcasts: number;
    sequences: number;
    emails: number;
    taggedContacts: number;
    tags: number;
    footersReplaced: number;
  };
  rejectionByCode: Record<string, number>;
  rejections: EmailDataRejection[];
  warnings: Array<{ sourceId: string; code: EmailDataWarningCode }>;
};

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function idOf(value: unknown): string | null {
  const record = asRecord(value);
  if (record && typeof record.$oid === "string") return record.$oid;
  return typeof value === "string" && value ? value : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function dateOf(value: unknown): Date | null {
  const record = asRecord(value);
  let raw: unknown = record && "$date" in record ? record.$date : value;
  const nested = asRecord(raw);
  if (nested && typeof nested.$numberLong === "string") raw = Number(nested.$numberLong);
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

function numberOf(value: unknown): number | null {
  const record = asRecord(value);
  const raw = record
    ? (record.$numberLong ?? record.$numberInt ?? record.$numberDouble)
    : value;
  const number = typeof raw === "string" ? Number(raw) : raw;
  return typeof number === "number" && Number.isFinite(number) ? number : null;
}

// ---------------------------------------------------------------------------
// Email documents
// ---------------------------------------------------------------------------

const HEX = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
const PIXELS = /^\d+(?:\.\d+)?px$/;
const isHex = (value: unknown): value is string => typeof value === "string" && HEX.test(value);
const isPixels = (value: unknown): value is string =>
  typeof value === "string" && PIXELS.test(value);

/** SendLit's blank marketing email style, for what v0's lacks. */
const DEFAULT_STYLE = {
  colors: {
    background: "#ffffff",
    foreground: "#111827",
    border: "#ffffff",
    accent: "#2563eb",
    accentForeground: "#ffffff",
  },
  typography: {
    header: { fontFamily: "Helvetica, sans-serif", letterSpacing: "0px", textTransform: "none", textDecoration: "none" },
    text: { fontFamily: "Helvetica, sans-serif", fontSize: "16px", lineHeight: "1.7", letterSpacing: "0px", textTransform: "none", textDecoration: "none" },
    link: { fontFamily: "Helvetica, sans-serif", fontSize: "14px", lineHeight: "1.5", letterSpacing: "0px", textTransform: "none", textDecoration: "none" },
  },
  interactives: {
    button: { padding: { x: "20px", y: "10px" }, border: { width: "0px", radius: "8px", style: "solid" } },
    link: { padding: { x: "0px", y: "0px" } },
  },
  structure: {
    page: {
      background: "#ffffff",
      foreground: "#111827",
      width: "640px",
      marginY: "24px",
      borderWidth: "0px",
      borderStyle: "solid",
      borderRadius: "0px",
    },
    section: { padding: { x: "32px", y: "18px" } },
  },
};

/** SendLit's managed footer, which carries the mailing address and the
 * unsubscribe link that v0 emails wrote into their own last block. */
const DEFAULT_FOOTER = {
  alignment: "center",
  fontSize: "12px",
  foregroundColor: "#64748b",
  backgroundColor: "transparent",
  paddingTop: "16px",
  paddingBottom: "16px",
  paddingX: "24px",
};

/** Variables only SendLit's footer may use. */
const FOOTER_VARIABLE = /{{-?\s*(address|unsubscribe_link)\b[^}]*}}/;

function pick(
  source: unknown,
  fallback: Record<string, string>,
  valid: Record<string, (value: unknown) => boolean>,
): Record<string, string> {
  const record = asRecord(source) ?? {};
  const out: Record<string, string> = { ...fallback };
  for (const [key, check] of Object.entries(valid)) {
    if (check(record[key])) out[key] = record[key] as string;
  }
  return out;
}

function padding(source: unknown, fallback: { x: string; y: string }) {
  return pick(source, fallback, { x: isPixels, y: isPixels });
}

function typographySection(source: unknown, fallback: Record<string, string>) {
  const record = asRecord(source);
  if (!record) return { ...fallback };
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/** v0's style, kept where SendLit accepts it and SendLit's default elsewhere. */
function emailStyle(source: unknown): JsonRecord {
  const style = asRecord(source) ?? {};
  const typography = asRecord(style.typography) ?? {};
  const interactives = asRecord(style.interactives) ?? {};
  const button = asRecord(interactives.button) ?? {};
  const link = asRecord(interactives.link) ?? {};
  const structure = asRecord(style.structure) ?? {};
  const page = asRecord(structure.page) ?? {};
  const section = asRecord(structure.section) ?? {};
  const isText = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  return {
    colors: pick(style.colors, DEFAULT_STYLE.colors, {
      background: isHex,
      foreground: isHex,
      border: isHex,
      accent: isHex,
      accentForeground: isHex,
    }),
    typography: {
      header: typographySection(typography.header, DEFAULT_STYLE.typography.header),
      text: typographySection(typography.text, DEFAULT_STYLE.typography.text),
      link: typographySection(typography.link, DEFAULT_STYLE.typography.link),
    },
    interactives: {
      button: {
        padding: padding(button.padding, DEFAULT_STYLE.interactives.button.padding),
        border: pick(button.border, DEFAULT_STYLE.interactives.button.border, {
          width: isPixels,
          radius: isPixels,
          style: isText,
        }),
      },
      link: { padding: padding(link.padding, DEFAULT_STYLE.interactives.link.padding) },
    },
    structure: {
      page: pick(page, DEFAULT_STYLE.structure.page, {
        background: isHex,
        foreground: isHex,
        width: isPixels,
        marginY: isPixels,
        borderWidth: isPixels,
        borderStyle: isText,
        borderRadius: isPixels,
      }),
      section: { padding: padding(section.padding, DEFAULT_STYLE.structure.section.padding) },
    },
  };
}

/** Each block's required settings, as SendLit checks them on write. */
const BLOCK_CHECKS: Record<string, (settings: JsonRecord) => boolean> = {
  text: (s) => typeof s.content === "string",
  link: (s) => typeof s.text === "string" && text(s.url).length > 0,
  image: (s) => text(s.src).length > 0,
  separator: () => true,
  spacer: (s) => s.height === undefined || isPixels(s.height),
  columns: (s) => typeof s.left === "string" && typeof s.right === "string",
  html: (s) => typeof s.code === "string",
};

/** The footer v0 wrote by hand, in SendLit's footer settings. */
function footerSettings(settings: JsonRecord): Record<string, string> {
  return pick(settings, DEFAULT_FOOTER, {
    alignment: (value) => value === "left" || value === "center" || value === "right",
    fontSize: isPixels,
    foregroundColor: isHex,
    backgroundColor: (value) => value === "transparent" || isHex(value),
    paddingTop: isPixels,
    paddingBottom: isPixels,
  });
}

/**
 * A v0 email document in SendLit's write format. The lines of v0's own
 * footer (the mailing address and unsubscribe link) give way to SendLit's
 * managed footer, which takes their alignment, size and colors. Blocks
 * SendLit wouldn't accept are dropped and counted.
 */
export function toSendLitEmailContent(
  source: unknown,
  previewText?: unknown,
): { content: EmailContent; droppedBlocks: number; footerReplaced: boolean } | null {
  const document = asRecord(source);
  if (!document || !Array.isArray(document.content)) return null;
  const meta = asRecord(document.meta) ?? {};
  const preview = text(meta.previewText) || text(previewText);
  const blocks: EmailContent["content"] = [];
  let footer: Record<string, string> | null = null;
  let droppedBlocks = 0;
  for (const raw of document.content) {
    const block = asRecord(raw);
    const blockType = text(block?.blockType);
    const settings = { ...(asRecord(block?.settings) ?? {}) };
    const check = BLOCK_CHECKS[blockType];
    if (!block || !check || !check(settings)) {
      droppedBlocks += 1;
      continue;
    }
    if (FOOTER_VARIABLE.test(JSON.stringify(settings))) {
      if (blockType !== "text") {
        droppedBlocks += 1;
        continue;
      }
      // v0's footer: SendLit's takes its place, and any other lines stay.
      footer = footerSettings(settings);
      const rest = String(settings.content)
        .split("\n")
        .filter((line) => !FOOTER_VARIABLE.test(line))
        .join("\n")
        .trim();
      if (!rest) continue;
      settings.content = rest;
    }
    const id = typeof block.id === "string" ? { id: block.id } : {};
    blocks.push({ ...id, blockType, settings });
  }
  blocks.push({ blockType: "footer", settings: footer ?? { ...DEFAULT_FOOTER } });
  return {
    content: {
      style: emailStyle(document.style),
      meta: { previewText: preview },
      content: blocks,
    },
    droppedBlocks,
    footerReplaced: footer !== null,
  };
}

// ---------------------------------------------------------------------------
// Audience filters
// ---------------------------------------------------------------------------

/** The 1.0 permission that stands for each v0 permission in a filter. */
const V0_FILTER_PERMISSIONS: Record<string, string> = {
  "course:manage": "products:write",
  "course:manage_any": "products:delete",
  "course:publish": "products:publish",
  "media:manage": "media:write",
  "media:upload": "media:write",
  "site:manage": "storefront:publish",
  "setting:manage": "school:write",
  "user:manage": "members:manage",
  "community:manage": "communities:moderate",
};

type FilterContext = {
  products: ReadonlySet<string>;
};

/** One v0 filter condition in CourseLit's filter format, or null when 1.0
 * has nothing like it. */
function filterItem(raw: unknown, context: FilterContext): ContactFilter | null {
  const item = asRecord(raw);
  const name = text(item?.name);
  const condition = text(item?.condition);
  const value = text(item?.value);
  const valueLabel = text(item?.valueLabel);
  switch (name) {
    case "email":
      return ["Is exactly", "Contains", "Does not contain"].includes(condition) && value
        ? { name, condition: condition as "Is exactly", value }
        : null;
    case "product":
      return (condition === "Has" || condition === "Does not have") && context.products.has(value)
        ? { name, condition, value, ...(valueLabel ? { valueLabel } : {}) }
        : null;
    case "community":
      // 1.0 has one community per school; v0's are spaces in it.
      if (condition === "Member of") return { name, condition: "Is a member" };
      if (condition === "Not a member of") return { name, condition: "Is not a member" };
      return null;
    case "lastActive":
    case "signedUp": {
      if (!["Before", "After", "On"].includes(condition)) return null;
      const numeric = /^\d+$/.test(value) ? Number(value) : value;
      const date = new Date(numeric);
      return Number.isNaN(date.getTime())
        ? null
        : { name, condition: condition as "Before", value: date.toISOString() };
    }
    case "subscription":
      return condition === "Subscribed" || condition === "Not subscribed"
        ? { name, condition }
        : null;
    case "tag":
      return (condition === "Has" || condition === "Does not have") && value
        ? { name, condition, value }
        : null;
    case "permission": {
      const permission = V0_FILTER_PERMISSIONS[value];
      return (condition === "Has" || condition === "Does not have") && permission
        ? ({ name, condition, value: permission } as ContactFilter)
        : null;
    }
    default:
      return null;
  }
}

/** A v0 filter in SendLit's format. v0 joined conditions with "or" when it
 * named no aggregator. */
function audienceFilter(
  raw: unknown,
  context: FilterContext,
): { filter: SendLitSegmentFilter; dropped: number } {
  const record = asRecord(raw);
  const aggregator = record?.aggregator === "and" ? "and" : "or";
  const items = Array.isArray(record?.filters) ? record.filters : [];
  const filters: ContactFilter[] = [];
  let dropped = 0;
  for (const item of items) {
    const translated = filterItem(item, context);
    if (translated) filters.push(translated);
    else dropped += 1;
  }
  const set: ContactFilterSet = { version: 1, aggregator, filters };
  return { filter: toSendLitFilter(set), dropped };
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

/** v0's trigger in SendLit's terms, or null to keep SendLit's default. */
function sequenceTrigger(
  raw: unknown,
  context: FilterContext & { communityPublicId: string | null },
): { trigger: PlannedSequence["trigger"]; moved: boolean } {
  const trigger = asRecord(raw);
  const type = text(trigger?.type);
  const data = text(trigger?.data);
  switch (type) {
    case "subscriber:added":
      return { trigger: { triggerType: type }, moved: true };
    case "tag:added":
    case "tag:removed":
      return data
        ? { trigger: { triggerType: type, triggerData: data }, moved: true }
        : { trigger: null, moved: false };
    case "product:purchased":
      if (data && !context.products.has(data)) return { trigger: null, moved: false };
      return {
        trigger: toSendLitTrigger({ triggerType: type, triggerData: data || null }) as PlannedSequence["trigger"],
        moved: true,
      };
    case "community:joined":
    case "community:left":
      if (!context.communityPublicId) return { trigger: null, moved: false };
      return {
        trigger: toSendLitTrigger({
          triggerType: type,
          triggerData: data ? context.communityPublicId : null,
        }) as PlannedSequence["trigger"],
        moved: true,
      };
    default:
      return { trigger: null, moved: !type || type === "date:occurred" };
  }
}

function emailAction(raw: unknown): PlannedEmail["action"] {
  const action = asRecord(raw);
  const type = text(action?.type);
  if (type !== "tag:add" && type !== "tag:remove") return null;
  return { actionType: type, actionData: asRecord(action?.data) ?? {} };
}

/**
 * Plans the move of a v0 school's email data and, with `apply`, queues the
 * job that creates it in the school's SendLit team.
 */
export async function importLegacyEmailData(
  db: AppDb,
  input: {
    schoolId: string;
    data: {
      templates: readonly unknown[];
      segments: readonly unknown[];
      sequences: readonly unknown[];
      users: readonly unknown[];
    };
    clock: Clock;
    mode: "dry_run" | "apply";
    sourceSystem?: string;
  },
): Promise<EmailDataResult> {
  const { data, clock } = input;
  const sourceSystem = input.sourceSystem ?? SOURCE_SYSTEM;
  const result: EmailDataResult = {
    counts: {
      seen: data.templates.length + data.segments.length + data.sequences.length,
      ready: 0,
      rejected: 0,
      templates: 0,
      segments: 0,
      broadcasts: 0,
      sequences: 0,
      emails: 0,
      taggedContacts: 0,
      tags: 0,
      footersReplaced: 0,
    },
    rejectionByCode: {},
    rejections: [],
    warnings: [],
  };
  const reject = (
    sourceCollection: string,
    sourceId: string | null,
    code: EmailDataRejection["code"],
    details: EmailDataRejection["details"] = {},
  ) => {
    result.rejections.push({ sourceCollection, sourceId, code, details });
    result.counts.rejected += 1;
    result.rejectionByCode[code] = (result.rejectionByCode[code] ?? 0) + 1;
  };
  const warn = (sourceId: string, code: EmailDataWarningCode) =>
    result.warnings.push({ sourceId, code });

  const products = new Set(
    (
      await db
        .select({ publicId: schema.products.publicId })
        .from(schema.products)
        .where(eq(schema.products.schoolId, input.schoolId))
    ).map((row) => row.publicId),
  );
  const [community] = await db
    .select({ publicId: schema.communities.publicId })
    .from(schema.communities)
    // 0.74's deleted communities move as deleted rows; triggers go to the live one.
    .where(and(eq(schema.communities.schoolId, input.schoolId), isNull(schema.communities.deletedAt)))
    .limit(1);
  const context = { products, communityPublicId: community?.publicId ?? null };
  const plan: EmailImportPlan = { templates: [], segments: [], sequences: [], tags: [] };
  const content = (sourceId: string, raw: unknown, previewText?: unknown) => {
    const converted = toSendLitEmailContent(raw, previewText);
    if (!converted) return null;
    if (converted.droppedBlocks > 0) warn(sourceId, "email_block_dropped");
    if (converted.footerReplaced) result.counts.footersReplaced += 1;
    return converted.content;
  };

  const seen = new Set<string>();
  const firstTime = (collection: string, sourceId: string) => {
    const key = `${collection}:${sourceId}`;
    if (seen.has(key)) {
      reject(collection, sourceId, "duplicate_source_id");
      return false;
    }
    seen.add(key);
    return true;
  };

  for (const raw of data.templates) {
    const record = asRecord(raw);
    const sourceId = idOf(record?._id);
    if (!record || !sourceId) {
      reject(EMAIL_COLLECTIONS.templates, sourceId, "invalid_record");
      continue;
    }
    if (!firstTime(EMAIL_COLLECTIONS.templates, sourceId)) continue;
    const converted = content(sourceId, record.content);
    if (!converted) {
      reject(EMAIL_COLLECTIONS.templates, sourceId, "invalid_content");
      continue;
    }
    plan.templates.push({ sourceId, title: text(record.title) || "Untitled template", content: converted });
    result.counts.templates += 1;
    result.counts.ready += 1;
  }

  for (const raw of data.segments) {
    const record = asRecord(raw);
    const sourceId = idOf(record?._id);
    if (!record || !sourceId) {
      reject(EMAIL_COLLECTIONS.segments, sourceId, "invalid_record");
      continue;
    }
    if (!firstTime(EMAIL_COLLECTIONS.segments, sourceId)) continue;
    const { filter, dropped } = audienceFilter(record.filter, context);
    if (dropped > 0) warn(sourceId, "filter_condition_dropped");
    plan.segments.push({ sourceId, name: text(record.name) || "Untitled segment", filter });
    result.counts.segments += 1;
    result.counts.ready += 1;
  }

  for (const raw of data.sequences) {
    const record = asRecord(raw);
    const sourceId = idOf(record?._id);
    const type = record?.type === "broadcast" || record?.type === "sequence" ? record.type : null;
    if (!record || !sourceId || !type) {
      reject(EMAIL_COLLECTIONS.sequences, sourceId, "invalid_record");
      continue;
    }
    if (!firstTime(EMAIL_COLLECTIONS.sequences, sourceId)) continue;
    const byId = new Map<string, JsonRecord>();
    for (const email of Array.isArray(record.emails) ? record.emails : []) {
      const emailRecord = asRecord(email);
      const emailId = text(emailRecord?.emailId);
      if (emailRecord && emailId && !byId.has(emailId)) byId.set(emailId, emailRecord);
    }
    // v0 sends in `emailsOrder`; emails missing from it follow.
    const order = (Array.isArray(record.emailsOrder) ? record.emailsOrder : [])
      .map(text)
      .filter((id) => byId.has(id));
    for (const id of byId.keys()) if (!order.includes(id)) order.push(id);

    const emails: PlannedEmail[] = [];
    for (const emailId of order) {
      const email = byId.get(emailId)!;
      const converted = content(sourceId, email.content, email.previewText);
      if (!converted) {
        warn(sourceId, "email_block_dropped");
        continue;
      }
      emails.push({
        sourceId: `${sourceId}:${emailId}`,
        subject: text(email.subject),
        content: converted,
        delayInMillis: Math.max(0, numberOf(email.delayInMillis) ?? 0),
        published: email.published === true,
        action: emailAction(email.action),
      });
    }
    if (emails.length === 0) {
      reject(EMAIL_COLLECTIONS.sequences, sourceId, "invalid_content", { type });
      continue;
    }

    // A SendLit broadcast's title is its email's subject, so it takes the
    // subject v0's readers saw.
    const title =
      (type === "broadcast" ? emails[0]!.subject : "") ||
      text(record.title) ||
      (type === "broadcast" ? "Untitled broadcast" : "Untitled sequence");
    const report = asRecord(asRecord(record.report)?.broadcast);
    const sentAt = type === "broadcast" ? dateOf(report?.sentAt) : null;
    if (sentAt) {
      warn(sourceId, "broadcast_sent_kept_as_draft");
    } else if (record.status === "active") {
      warn(sourceId, "sequence_not_started");
    }

    const { trigger, moved } =
      type === "sequence" ? sequenceTrigger(record.trigger, context) : { trigger: null, moved: true };
    if (!moved) warn(sourceId, "trigger_not_moved");
    const filter = audienceFilter(record.filter, context);
    const exclude = asRecord(record.excludeFilter)
      ? audienceFilter(record.excludeFilter, context)
      : null;
    if (filter.dropped + (exclude?.dropped ?? 0) > 0) warn(sourceId, "filter_condition_dropped");

    plan.sequences.push({
      sourceId,
      type,
      title,
      trigger,
      filter: filter.filter,
      excludeFilter: exclude && exclude.filter.filters.length > 0 ? exclude.filter : null,
      emails,
    });
    result.counts[type === "broadcast" ? "broadcasts" : "sequences"] += 1;
    result.counts.emails += emails.length;
    result.counts.ready += 1;
  }

  // Tags live on people in v0 and on contacts in SendLit.
  const tagsByUser = new Map<string, string[]>();
  for (const raw of data.users) {
    const record = asRecord(raw);
    const userId = text(record?.userId) || idOf(record?._id);
    const tags = Array.isArray(record?.tags)
      ? [...new Set(record.tags.map(text).filter(Boolean))]
      : [];
    if (userId && tags.length > 0) tagsByUser.set(userId, tags);
  }
  if (tagsByUser.size > 0) {
    const mappings = await db
      .select({
        sourceId: schema.migrationMappings.sourceId,
        targetId: schema.migrationMappings.targetId,
      })
      .from(schema.migrationMappings)
      .where(
        and(
          eq(schema.migrationMappings.sourceSystem, sourceSystem),
          eq(schema.migrationMappings.sourceCollection, "users"),
          inArray(schema.migrationMappings.sourceId, [...tagsByUser.keys()]),
          inArray(schema.migrationMappings.targetTable, ["school_accounts", "learners"]),
          mappedInSchool(input.schoolId),
        ),
      );
    const tagsByAccount = new Map<string, Set<string>>();
    for (const mapping of mappings) {
      const tags = tagsByAccount.get(mapping.targetId) ?? new Set<string>();
      for (const tag of tagsByUser.get(mapping.sourceId) ?? []) tags.add(tag);
      tagsByAccount.set(mapping.targetId, tags);
    }
    for (const [schoolAccountId, tags] of tagsByAccount) {
      plan.tags.push({ schoolAccountId, tags: [...tags] });
      result.counts.taggedContacts += 1;
      result.counts.tags += tags.size;
    }
  }

  const empty =
    plan.templates.length + plan.segments.length + plan.sequences.length + plan.tags.length === 0;
  if (input.mode !== "apply" || empty) return result;

  const now = clock.now();
  const runId = uuidv7(clock);
  await db.insert(schema.migrationRuns).values({
    id: runId,
    sourceSystem,
    scope: "email_data",
    mode: "apply",
    status: "running",
    counts: { ...result.counts },
    startedAt: now,
  });
  if (result.rejections.length > 0) {
    await db.insert(schema.migrationRejections).values(
      result.rejections.map((item) => ({
        id: uuidv7(clock),
        runId,
        sourceSystem,
        sourceCollection: item.sourceCollection,
        sourceId: item.sourceId,
        code: item.code,
        details: item.details,
        createdAt: now,
      })),
    );
  }
  const payload: EmailImportPayload = { runId, sourceSystem, plan };
  await db.insert(schema.integrationOutboxJobs).values({
    id: uuidv7(clock),
    schoolId: input.schoolId,
    provider: "sendlit",
    type: EMAIL_IMPORT_JOB,
    payload,
    status: "pending",
    nextAttemptAt: now,
    createdAt: now,
    updatedAt: now,
  });
  return result;
}
