"use client";

import type { ImportContactsResult } from "@courselit/api-contract";
import { Upload } from "lucide-react";
import Papa from "papaparse";
import { useState } from "react";
import { Button } from "@/components/ui/codelit/button";
import { Checkbox } from "@/components/ui/codelit/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/codelit/dialog";
import { Input } from "@/components/ui/codelit/input";
import { Label } from "@/components/ui/codelit/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import {
  type ContactImportField,
  type ContactImportStatus,
  guessContactImportField,
  guessImportStatusFromFileName,
  importsSubscribed,
  type ParsedCsv,
  toImportRows,
} from "@/lib/contact-import";

/** Rows sent per request; the API accepts at most 1000. */
const CHUNK_SIZE = 1000;

const FIELD_LABELS: Record<ContactImportField, string> = {
  email: "Email",
  name: "Name",
  first_name: "First name",
  last_name: "Last name",
  tags: "Tags (comma-separated)",
  status: "Subscription status",
  created_at: "Signup date",
  opted_in_at: "Opt-in date (consent record)",
  tag_from_value: "Tag from value",
  custom_field: "Custom field",
  ignore: "Don't import",
};

const SKIP_REASONS: Record<ImportContactsResult["skipped"][number]["reason"], string> =
  {
    invalid_email: "Invalid email address",
    duplicate: "Duplicate of an earlier row",
    pending_confirmation: "Never confirmed their subscription",
    unknown_status: "Unrecognised status",
    plan_limit_reached: "Over your plan's contact limit",
    deletion_pending: "Contact is being deleted",
  };

const ERROR_MESSAGES: Record<string, string> = {
  email_not_ready: "Email isn't set up for this school yet. Try again in a few minutes",
  consent_confirmation_required:
    "Confirm that these people agreed to receive marketing email",
};

const FILE_STATUS_LABELS: Record<ContactImportStatus, string> = {
  subscribed: "Subscribed",
  unsubscribed: "Unsubscribed",
  bounced: "Bounced or cleaned (suppressed)",
  complained: "Marked as spam (suppressed)",
};

type Step = "pick" | "map" | "importing" | "done";

async function importBatch(
  schoolId: string,
  body: Record<string, unknown>,
): Promise<ImportContactsResult> {
  const response = await fetch("/api/v1/contacts/import", {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json", "x-school-id": schoolId },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reason = data?.details?.reason as string | undefined;
    throw new Error(
      (reason && ERROR_MESSAGES[reason]) || data?.message || "The import stopped",
    );
  }
  return data as ImportContactsResult;
}

/**
 * Imports contacts from another platform's CSV export (beehiiv, Mailchimp,
 * Substack, Kit, ...). The file is parsed in the browser, columns are mapped
 * (pre-filled from common export headers) and rows are sent in chunks; the
 * API decides each row's status and reports what it skipped.
 */
export function ImportContactsDialog({
  schoolId,
  onImported,
}: {
  schoolId: string;
  onImported: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>("pick");
  const [csv, setCsv] = useState<ParsedCsv | null>(null);
  const [mapping, setMapping] = useState<Record<string, ContactImportField>>({});
  const [tagsForAll, setTagsForAll] = useState("");
  const [importPending, setImportPending] = useState(false);
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [fileStatus, setFileStatus] = useState<ContactImportStatus>("subscribed");
  const [imported, setImported] = useState(0);
  const [result, setResult] = useState<ImportContactsResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setStep("pick");
    setCsv(null);
    setMapping({});
    setTagsForAll("");
    setImportPending(false);
    setConsentConfirmed(false);
    setFileStatus("subscribed");
    setImported(0);
    setResult(null);
    setError(null);
  }

  function pickFile(file: File | undefined) {
    if (!file) return;
    setError(null);
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: "greedy",
      complete: ({ data, meta }) => {
        const headers = (meta.fields ?? []).filter((header) => header.trim());
        if (headers.length === 0 || data.length === 0) {
          setError("The file has no header row or no contacts.");
          return;
        }
        const guessed = Object.fromEntries(
          headers.map((header) => [header, guessContactImportField(header)]),
        );
        // Keep only the first email-looking column as the email.
        let emailSeen = false;
        for (const header of headers) {
          if (guessed[header] !== "email") continue;
          if (emailSeen) guessed[header] = "ignore";
          emailSeen = true;
        }
        setCsv({ fileName: file.name, headers, rows: data });
        setFileStatus(guessImportStatusFromFileName(file.name) ?? "subscribed");
        setMapping(guessed);
        setStep("map");
      },
      error: (err) => setError(`Couldn't read the file: ${err.message}`),
    });
  }

  const emailColumns = csv
    ? csv.headers.filter((header) => mapping[header] === "email").length
    : 0;
  const hasStatusColumn = csv
    ? csv.headers.some((header) => mapping[header] === "status")
    : false;
  const needsConsent =
    csv && emailColumns === 1
      ? importsSubscribed(toImportRows(csv, mapping, fileStatus))
      : false;

  async function runImport() {
    if (!csv) return;
    const rows = toImportRows(csv, mapping, fileStatus);
    const tags = tagsForAll
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean);
    const total: ImportContactsResult = {
      created: 0,
      updated: 0,
      unchanged: 0,
      suppressed: 0,
      skipped: [],
    };
    setStep("importing");
    setError(null);
    try {
      for (let start = 0; start < rows.length; start += CHUNK_SIZE) {
        const chunk = await importBatch(schoolId, {
          contacts: rows.slice(start, start + CHUNK_SIZE),
          ...(tags.length > 0 && { tags }),
          pending: importPending ? "unsubscribed" : "skip",
          source: csv.fileName.slice(0, 200),
          ...(consentConfirmed && { consentConfirmed: true }),
        });
        total.created += chunk.created;
        total.updated += chunk.updated;
        total.unchanged += chunk.unchanged;
        total.suppressed += chunk.suppressed;
        total.skipped.push(...chunk.skipped);
        setImported(Math.min(start + CHUNK_SIZE, rows.length));
      }
    } catch (err) {
      setError(
        `${err instanceof Error ? err.message : "The import stopped"}. Rows before the failure were imported; importing the file again is safe.`,
      );
    }
    setResult(total);
    setStep("done");
    onImported();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (step === "importing") return;
        setOpen(next);
        if (!next) reset();
      }}
    >
      <Button variant="outline" onClick={() => setOpen(true)}>
        <Upload className="size-4" />
        Import
      </Button>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Import contacts</DialogTitle>
          <DialogDescription>
            Upload a CSV export from beehiiv, Mailchimp, Substack, Kit or any other
            tool. Unsubscribed, bounced and spam-complaint contacts stay that way, and
            nobody is re-subscribed.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}

        {step === "pick" && (
          <div className="space-y-2">
            <Label htmlFor="import-file">CSV file</Label>
            <Input
              id="import-file"
              type="file"
              accept=".csv,text/csv"
              onChange={(event) => pickFile(event.target.files?.[0])}
            />
            <p className="text-sm text-muted-foreground">
              The first row must name the columns. One column has to hold the email
              address.
            </p>
          </div>
        )}

        {step === "map" && csv && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {csv.fileName}: {csv.rows.length.toLocaleString()} rows. Check how each
              column is imported.
            </p>
            <div className="max-h-80 overflow-y-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="text-left text-muted-foreground">
                  <tr className="border-b">
                    <th className="p-2 font-medium">Column</th>
                    <th className="p-2 font-medium">First value</th>
                    <th className="p-2 font-medium">Import as</th>
                  </tr>
                </thead>
                <tbody>
                  {csv.headers.map((header) => (
                    <tr key={header} className="border-b last:border-0">
                      <td className="p-2 font-medium">{header}</td>
                      <td className="max-w-48 truncate p-2 text-muted-foreground">
                        {csv.rows.find((row) => row[header]?.trim())?.[header] ?? ""}
                      </td>
                      <td className="p-2">
                        <Select
                          value={mapping[header]}
                          onValueChange={(field) =>
                            setMapping({
                              ...mapping,
                              [header]: field as ContactImportField,
                            })
                          }
                        >
                          <SelectTrigger
                            className="w-52"
                            aria-label={`Import ${header} as`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {Object.entries(FIELD_LABELS).map(([field, label]) => (
                              <SelectItem key={field} value={field}>
                                {label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {emailColumns !== 1 && (
              <p className="text-sm text-destructive">
                Choose exactly one column to import as Email.
              </p>
            )}
            {!hasStatusColumn && (
              <div className="space-y-1.5">
                <Label htmlFor="import-file-status">Everyone in this file is</Label>
                <Select
                  value={fileStatus}
                  onValueChange={(value) => setFileStatus(value as ContactImportStatus)}
                >
                  <SelectTrigger id="import-file-status" className="w-72">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(FILE_STATUS_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-sm text-muted-foreground">
                  The file has no status column. Mailchimp exports one file per status;
                  import its unsubscribed and cleaned files with the matching status.
                </p>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="import-tags">Add tags to every contact (optional)</Label>
              <Input
                id="import-tags"
                value={tagsForAll}
                onChange={(event) => setTagsForAll(event.target.value)}
                placeholder="e.g. beehiiv, imported-2026-10"
              />
            </div>
            <div className="flex items-start gap-2">
              <Checkbox
                id="import-pending"
                checked={importPending}
                onCheckedChange={(checked) => setImportPending(checked === true)}
              />
              <Label htmlFor="import-pending" className="leading-snug font-normal">
                <span>
                  Import contacts who never confirmed (Pending, Needs approval) as
                  unsubscribed, tagged &quot;pending&quot;. Otherwise they are skipped.
                </span>
              </Label>
            </div>
            {needsConsent && (
              <div className="flex items-start gap-2 rounded-md border p-3">
                <Checkbox
                  id="import-consent"
                  checked={consentConfirmed}
                  onCheckedChange={(checked) => setConsentConfirmed(checked === true)}
                />
                <Label htmlFor="import-consent" className="leading-snug font-normal">
                  <span>
                    <span className="font-medium">
                      These people agreed to receive marketing email from us.
                    </span>{" "}
                    Required to import contacts as subscribed. It&apos;s kept in each
                    contact&apos;s consent history.
                  </span>
                </Label>
              </div>
            )}
          </div>
        )}

        {step === "importing" && csv && (
          <p className="text-sm">
            Importing {imported.toLocaleString()} of {csv.rows.length.toLocaleString()}…
            keep this window open.
          </p>
        )}

        {step === "done" && result && (
          <div className="space-y-3">
            <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
              {(
                [
                  ["Created", result.created],
                  ["Updated", result.updated],
                  ["Unchanged", result.unchanged],
                  ["Suppressed", result.suppressed],
                  ["Skipped", result.skipped.length],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="rounded-md border p-2">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="text-lg font-semibold">{value.toLocaleString()}</dd>
                </div>
              ))}
            </dl>
            {result.skipped.length > 0 && (
              <div className="max-h-60 overflow-y-auto rounded-md border">
                <table className="w-full text-sm">
                  <thead className="text-left text-muted-foreground">
                    <tr className="border-b">
                      <th className="p-2 font-medium">Line</th>
                      <th className="p-2 font-medium">Email</th>
                      <th className="p-2 font-medium">Why it was skipped</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.skipped.slice(0, 200).map((skipped) => (
                      <tr
                        key={`${skipped.row}-${skipped.email}`}
                        className="border-b last:border-0"
                      >
                        <td className="p-2">{skipped.row}</td>
                        <td className="p-2">{skipped.email}</td>
                        <td className="p-2">{SKIP_REASONS[skipped.reason]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          {step === "map" && (
            <>
              <Button variant="outline" onClick={reset}>
                Choose another file
              </Button>
              <Button
                onClick={runImport}
                disabled={emailColumns !== 1 || (needsConsent && !consentConfirmed)}
              >
                Import {csv?.rows.length.toLocaleString()} contacts
              </Button>
            </>
          )}
          {step === "done" && (
            <Button
              onClick={() => {
                setOpen(false);
                reset();
              }}
            >
              Done
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
