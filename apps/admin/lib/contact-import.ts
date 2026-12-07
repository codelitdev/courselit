/**
 * Reads another platform's CSV export (beehiiv, Mailchimp, Substack, Kit, ...)
 * into contact import rows: which field a column header most likely holds,
 * what a source status means, and the rows the import API takes. Ported from
 * the mailing service's own importer so both read files the same way.
 */
import type { ImportContactsBody } from "@courselit/api-contract";

export type ImportContactRow = ImportContactsBody["contacts"][number];

export const contactImportFields = [
  "email",
  "name",
  "first_name",
  "last_name",
  "tags",
  "status",
  "created_at",
  /** When the person opted in; kept as a claimed time in the consent history. */
  "opted_in_at",
  /** Each value becomes a `<column>:<value>` tag, e.g. beehiiv's `tier`. */
  "tag_from_value",
  "custom_field",
  "ignore",
] as const;
export type ContactImportField = (typeof contactImportFields)[number];

/** Normalized header (lowercase, runs of non-alphanumerics as `_`). */
export function normalizeImportHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

const HEADER_FIELDS: Record<string, ContactImportField> = {};
function headers(field: ContactImportField, names: string[]) {
  for (const name of names) HEADER_FIELDS[name] = field;
}
headers("email", [
  "email",
  "email_address",
  "e_mail",
  "emailaddress",
  "subscriber_email",
  "contact_email",
  "mail",
]);
headers("name", ["name", "full_name", "fullname", "display_name", "subscriber_name"]);
headers("first_name", ["first_name", "firstname", "fname", "given_name"]);
headers("last_name", ["last_name", "lastname", "lname", "surname", "family_name"]);
headers("tags", ["tags", "tag", "labels"]);
headers("status", [
  "status",
  "subscription_status",
  "subscriber_status",
  "member_status",
  "state",
]);
headers("created_at", [
  "created_at",
  "created",
  "created_date",
  "date_added",
  "signup_date",
  "sign_up_date",
  "joined_at",
]);
headers("opted_in_at", [
  "opted_in_at",
  "optin_time",
  "opt_in_time",
  "opt_in_date",
  "confirm_time",
  "subscribed_at",
  "subscribe_date",
  "subscription_date",
  "consent_date",
]);
headers("tag_from_value", ["tier", "plan", "subscription_tier"]);
// Written by the mailing service's own export; its suppression list and consent history
// carry them.
headers("ignore", [
  "suppression_reason",
  "consent_channel",
  "consent_source",
  "consent_wording",
]);

/** The field a column header most likely holds; anything
 * unrecognised becomes a custom field keyed by its normalized header. */
export function guessContactImportField(header: string): ContactImportField {
  return HEADER_FIELDS[normalizeImportHeader(header)] ?? "custom_field";
}

/** Strictness order: an import can move a contact right, never left. */
export const contactImportStatuses = [
  "subscribed",
  "unsubscribed",
  "bounced",
  "complained",
] as const;
export type ContactImportStatus = (typeof contactImportStatuses)[number];

export type ContactImportStatusResult =
  | { status: ContactImportStatus; tag?: string }
  | { skip: "pending_confirmation" | "unknown_status" };

const STATUS_VALUES: Record<string, ContactImportStatusResult> = {};
function statuses(result: ContactImportStatusResult, values: string[]) {
  for (const value of values) STATUS_VALUES[value] = result;
}
statuses({ status: "subscribed" }, [
  "",
  "active",
  "subscribed",
  "subscriber",
  "confirmed",
  "opted_in",
  "true",
  "yes",
  "1",
]);
// beehiiv's "Paused" subscribers still want the newsletter, just not now.
statuses({ status: "subscribed", tag: "paused" }, ["paused"]);
statuses({ status: "unsubscribed" }, [
  "unsubscribed",
  "unsubscribe",
  "inactive",
  "cancelled",
  "canceled",
  "opted_out",
  "disabled",
  "deactivated",
  "false",
  "no",
  "0",
]);
statuses({ status: "bounced" }, [
  "bounced",
  "bounce",
  "hard_bounce",
  "hard_bounced",
  "cleaned",
  "invalid",
]);
statuses({ status: "complained" }, [
  "complained",
  "complaint",
  "spam",
  "spam_complaint",
  "marked_as_spam",
  "abuse",
]);
statuses({ skip: "pending_confirmation" }, [
  "pending",
  "needs_approval",
  "unconfirmed",
  "awaiting_confirmation",
  "not_confirmed",
]);

/** Interprets a source status (case and punctuation insensitive). Pending
 * and unknown statuses are skipped by default; callers decide. */
export function normalizeImportStatus(
  raw: string | undefined,
): ContactImportStatusResult {
  return STATUS_VALUES[normalizeImportHeader(raw ?? "")] ?? { skip: "unknown_status" };
}

/**
 * The status every row of an export file has when the file itself says so:
 * Mailchimp exports one CSV per contact type (`subscribed_…`,
 * `unsubscribed_…`, `nonsubscribed_…`, `cleaned_…`) with no status column.
 */
export function guessImportStatusFromFileName(
  fileName: string,
): ContactImportStatus | null {
  const name = normalizeImportHeader(fileName.split(/[\\/]/).pop() ?? "");
  if (/^cleaned/.test(name)) return "bounced";
  if (/^(un|non_?)subscribed/.test(name)) return "unsubscribed";
  if (/^subscribed/.test(name)) return "subscribed";
  return null;
}

export interface ParsedCsv {
  fileName: string;
  headers: string[];
  rows: Record<string, string>[];
}

/** Builds the API rows from the CSV rows and the chosen column mapping. */
export function toImportRows(
  csv: ParsedCsv,
  mapping: Record<string, ContactImportField>,
  /** Every row's status, for files without a status column. */
  fileStatus: ContactImportStatus = "subscribed",
): ImportContactRow[] {
  const columns = (field: ContactImportField) =>
    csv.headers.filter((header) => mapping[header] === field);
  const [emailColumn] = columns("email");
  const hasStatusColumn = columns("status").length > 0;
  return csv.rows.map((record, index) => {
    const value = (header: string) => record[header]?.trim() ?? "";
    const first = (field: ContactImportField) =>
      columns(field)
        .map(value)
        .find((v) => v) || undefined;
    const name =
      first("name") ||
      [first("first_name"), first("last_name")].filter(Boolean).join(" ") ||
      undefined;
    const tags = [
      ...columns("tags").flatMap((header) => value(header).split(/[,;]/)),
      ...columns("tag_from_value")
        .filter((header) => value(header))
        .map((header) => `${normalizeImportHeader(header)}:${value(header)}`),
    ]
      // Mailchimp quotes each tag: "Tag A","Tag B".
      .map((tag) =>
        tag
          .trim()
          .replace(/^"(.*)"$/, "$1")
          .trim(),
      )
      .filter(Boolean);
    const customFields = Object.fromEntries(
      columns("custom_field")
        .filter((header) => value(header))
        .map((header) => [normalizeImportHeader(header), value(header)]),
    );
    return {
      // The header is line 1, so data row 0 is line 2 of the file.
      row: index + 2,
      email: value(emailColumn),
      ...(name && { name }),
      ...(tags.length > 0 && { tags }),
      ...(hasStatusColumn
        ? first("status") !== undefined && { status: first("status") }
        : fileStatus !== "subscribed" && { status: fileStatus }),
      ...(first("created_at") && { createdAt: first("created_at") }),
      ...(first("opted_in_at") && { optedInAt: first("opted_in_at") }),
      ...(Object.keys(customFields).length > 0 && { customFields }),
    };
  });
}

/** Whether any row would be imported subscribed, which needs the
 * importer's confirmation that these people agreed to marketing email. */
export function importsSubscribed(rows: ImportContactRow[]): boolean {
  return rows.some((row) => {
    const result = normalizeImportStatus(row.status);
    return "status" in result && result.status === "subscribed";
  });
}
