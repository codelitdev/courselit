import { parseArgs } from "node:util";
import {
  type CleanupDeps,
  type CleanupOptions,
  type CleanupResult,
  cleanUpSchool,
  DEFAULT_MEDIA_REQUESTS_PER_MINUTE,
  planSchoolCleanup,
  type SchoolReport,
} from "./school-cleanup.js";

export const USAGE = `Deletes schools whose grace period is over, and schools already marked deleted.
This can't be undone.

  bun run schools:cleanup                    list what would be deleted
  bun run schools:cleanup <school>...        the same for these schools only
  bun run schools:cleanup <school>... --delete --actor <you> --reason "<why>"
  bun run schools:cleanup --all --delete --actor <you> --reason "<why>"

<school> is a subdomain or a public school id. Without --delete nothing is
changed and no other service is called. Only one run can delete at a time.

  --moved-files keep|delete      What to do with files moved from a v0 school.
                                 That school may still use them, so a school with
                                 such files is skipped until you choose.
  --subscriptions-handled        You cancelled, at the payment provider, the
                                 learner subscriptions this can't cancel. Only
                                 with named schools.
  --media-requests-per-minute N  Default ${DEFAULT_MEDIA_REQUESTS_PER_MINUTE}. MediaLit's limit is shared with the live app.
`;

export type CleanupCommand = {
  names: string[] | null;
  /** Null for a dry run. */
  delete: CleanupOptions | null;
};

/** Reads the arguments; anything unknown or incomplete is an error. */
export function parseCleanupArgs(argv: string[]): CleanupCommand | "help" {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      all: { type: "boolean" },
      delete: { type: "boolean" },
      actor: { type: "string" },
      reason: { type: "string" },
      "moved-files": { type: "string" },
      "subscriptions-handled": { type: "boolean" },
      "media-requests-per-minute": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return "help";
  const names = positionals.length > 0 ? positionals : null;
  if (names && values.all) throw new Error("name schools or pass --all, not both");
  if (!values.delete) return { names, delete: null };
  if (!names && !values.all) throw new Error("--delete needs named schools or --all");
  const actor = values.actor?.trim();
  const reason = values.reason?.trim();
  if (!actor) throw new Error("--delete needs --actor <you>");
  if (!reason) throw new Error('--delete needs --reason "<why>"');
  const movedFiles = values["moved-files"];
  if (movedFiles !== undefined && movedFiles !== "keep" && movedFiles !== "delete") {
    throw new Error("--moved-files is keep or delete");
  }
  if (values["subscriptions-handled"] && !names) {
    throw new Error("--subscriptions-handled needs named schools");
  }
  const rate = Number(values["media-requests-per-minute"] ?? DEFAULT_MEDIA_REQUESTS_PER_MINUTE);
  if (!Number.isInteger(rate) || rate < 1) {
    throw new Error("--media-requests-per-minute is a whole number of 1 or more");
  }
  return {
    names,
    delete: {
      actor,
      reason,
      movedFiles,
      subscriptionsHandled: values["subscriptions-handled"] ?? false,
      mediaRequestsPerMinute: rate,
    },
  };
}

const megabytes = (bytes: number) => `${(bytes / 1024 ** 2).toFixed(1)} MB`;

function describe(school: SchoolReport): string[] {
  const since = school.graceEndsAt
    ? `, grace ended ${school.graceEndsAt.toISOString().slice(0, 10)}`
    : "";
  return [
    `${school.subdomain} (${school.publicId}) "${school.name}": ${school.status}${since}`,
    `  accounts ${school.learners}, files ${school.files} (${megabytes(school.bytes)})` +
      `${school.movedFiles ? `, ${school.movedFiles} of them moved from v0` : ""}` +
      `, live learner subscriptions ${school.liveSubscriptions}` +
      `, mailing team ${school.hasEmailTeam ? "yes" : "no"}`,
    school.blocked
      ? `  SKIP: ${school.blocked}`
      : school.needs
        ? `  would be deleted, but first: ${school.needs}`
        : "  would be deleted",
  ];
}

/** Runs the command and returns the exit code. */
export async function runCleanup(
  command: CleanupCommand,
  deps: Omit<CleanupDeps, "mediaLit" | "log">,
  io: { out: (line: string) => void; mediaLit: () => CleanupDeps["mediaLit"] },
): Promise<number> {
  const { schools, unknown } = await planSchoolCleanup(deps, command.names);
  for (const name of unknown) io.out(`${name}: no such school (it may be deleted already)`);
  if (!command.delete) {
    for (const school of schools) for (const line of describe(school)) io.out(line);
    const ready = schools.filter((school) => !school.blocked).length;
    io.out(`Dry run: ${ready} of ${schools.length} schools would be deleted. Nothing was changed.`);
    return unknown.length > 0 ? 1 : 0;
  }
  const mediaLit = io.mediaLit();
  const results: CleanupResult[] = [];
  for (const school of schools) {
    io.out(`${school.subdomain}: checking and deleting...`);
    const result = await cleanUpSchool(
      { ...deps, mediaLit, log: io.out },
      school.id,
      command.delete,
    );
    results.push(result);
    io.out(`${result.subdomain}: ${result.outcome}`);
    for (const note of result.notes) io.out(`  ${note}`);
  }
  const total = (outcome: CleanupResult["outcome"]) =>
    results.filter((result) => result.outcome === outcome).length;
  io.out(`Deleted ${total("deleted")}, skipped ${total("skipped")}, failed ${total("failed")}.`);
  // A named school that wasn't deleted is a failure; with --all, skipping one isn't.
  const missed = command.names ? total("skipped") + unknown.length : 0;
  return total("failed") + missed > 0 ? 1 : 0;
}
