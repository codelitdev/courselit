import { MediaLitRequestError, type MediaPurgeClient } from "./media-lit-client.js";
import { isAssetOfMedia } from "./media.js";
import {
  type FetchLike,
  getSendLitTeamPurge,
  purgeSendLitTeam,
  SendLitApiError,
  type SendLitConfig,
} from "./sendlit-client.js";

/**
 * The part of a school cleanup (school-cleanup.ts) that deletes what other
 * services hold. Everything here can be run again: what is already gone counts
 * as deleted, and any other failure throws, so the caller keeps the school's
 * rows, which hold the only record of these ids.
 */

const MAX_TRIES = 6;

export const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function statusOf(error: unknown): number | undefined {
  return error instanceof MediaLitRequestError || error instanceof SendLitApiError
    ? error.status
    : undefined;
}

/** Busy, rate limited, or no usable answer: worth another try. */
function worthRetrying(error: unknown, retryConflicts: boolean): boolean {
  if (error instanceof SendLitApiError) return error.retryable;
  const status = statusOf(error);
  if (status === undefined) {
    // Neither an error status nor an answer that made no sense: no answer.
    return !(error instanceof Error && error.message.startsWith("medialit_invalid_"));
  }
  return status === 429 || status >= 500 || (status === 409 && retryConflicts);
}

async function withRetries<T>(
  run: () => Promise<T>,
  sleep: (ms: number) => Promise<void>,
  retryConflicts = false,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= MAX_TRIES || !worthRetrying(error, retryConflicts)) throw error;
      const asked = error instanceof MediaLitRequestError ? error.retryAfterSeconds : null;
      await sleep(asked ? asked * 1000 : 1000 * 2 ** (attempt - 1));
    }
  }
}

export type SchoolFile = { mediaLitId: string; mediaLitGroup: string | null };

export type MediaPurgeResult = {
  deleted: number;
  /** Files another school also uses. */
  shared: number;
  /** Files moved from a v0 school, left for that school. */
  movedKept: number;
};

/**
 * Deletes a school's files for good: every file uploaded under its group,
 * whether or not the library still lists it, and the files its library records.
 * Deleting a file only moves it to the trash, so it is then deleted there.
 */
export async function purgeSchoolMedia(
  client: MediaPurgeClient,
  input: {
    schoolId: string;
    files: readonly SchoolFile[];
    /** Files whose deletion was queued; their library entry is gone. */
    queuedIds: readonly string[];
    deleteMovedFiles: boolean;
    /** Which of these files another school's library also lists. */
    usedElsewhere: (ids: string[]) => Promise<Set<string>>;
    requestsPerMinute: number;
    sleep: (ms: number) => Promise<void>;
    log: (line: string) => void;
  },
): Promise<MediaPurgeResult> {
  const { schoolId, sleep } = input;
  const gap = 60_000 / input.requestsPerMinute;
  let first = true;
  // The request limit is shared with the live app, so requests are spread out.
  const request = <T>(run: () => Promise<T>) =>
    withRetries(
      async () => {
        if (!first) await sleep(gap);
        first = false;
        return run();
      },
      sleep,
      true,
    );
  const unlessGone = async (run: () => Promise<void>) => {
    try {
      await request(run);
    } catch (error) {
      if (statusOf(error) !== 404) throw error;
    }
  };

  const live = new Set<string>();
  const listGroup = async () => {
    const ids: string[] = [];
    for (let page = 1; ; page += 1) {
      const result = await request(() => client.listGroupPage(schoolId, page));
      ids.push(...result.ids);
      if (result.last) return ids;
    }
  };
  for (const id of await listGroup()) live.add(id);

  const queued = new Set(input.queuedIds);
  const own = new Set(
    input.files.filter((file) => file.mediaLitGroup === null).map((file) => file.mediaLitId),
  );
  const trashed = new Set<string>();
  const moved = new Map(
    input.files
      .filter((file) => file.mediaLitGroup !== null)
      .map((file) => [file.mediaLitId, file] as const),
  );
  const mayTrash = (item: { mediaLitId: string; group: string | null }) => {
    if (item.group === schoolId || queued.has(item.mediaLitId)) return true;
    const file = moved.get(item.mediaLitId);
    return Boolean(file && input.deleteMovedFiles && isAssetOfMedia(item, file, schoolId));
  };
  for (let page = 1; ; page += 1) {
    const { items, last } = await request(() => client.listTrashPage(page));
    for (const item of items) if (mayTrash(item)) trashed.add(item.mediaLitId);
    if (last) break;
  }

  // Files the group listing didn't show: moved ones, and ones deleted already.
  let movedKept = 0;
  const unlisted = [...new Set([...own, ...queued, ...moved.keys()])].filter(
    (id) => !live.has(id) && !trashed.has(id),
  );
  for (const id of unlisted) {
    const file = moved.get(id);
    if (file && !input.deleteMovedFiles && !queued.has(id)) {
      movedKept += 1;
      continue;
    }
    try {
      const asset = await request(() => client.getAsset({ schoolId, mediaLitId: id }));
      // An id that turns out to name someone else's file is left alone.
      if (queued.has(id) || isAssetOfMedia(asset, file ?? { mediaLitGroup: null }, schoolId)) {
        live.add(id);
      }
    } catch (error) {
      if (statusOf(error) !== 404) throw error;
    }
  }

  const all = [...new Set([...live, ...trashed])];
  const shared = await input.usedElsewhere(all);
  const remove = all.filter((id) => !shared.has(id));
  let deleted = 0;
  for (const id of remove) {
    if (live.has(id)) await unlessGone(() => client.deleteAsset({ schoolId, mediaLitId: id }));
    await unlessGone(() => client.deleteFromTrash(id));
    deleted += 1;
    if (deleted % 50 === 0) input.log(`  files: ${deleted} of ${remove.length} deleted`);
  }

  const left = (await listGroup()).filter((id) => !shared.has(id));
  if (left.length > 0) throw new Error(`${left.length} files are still there after deleting them`);
  return { deleted, shared: shared.size, movedKept };
}

export type EmailTeam = { remoteTeamId: string; externalId: string };

type EmailOptions = {
  config: SendLitConfig;
  fetcher?: FetchLike;
  sleep: (ms: number) => Promise<void>;
};

const PURGE_POLL_MS = 10_000;
/** 30 minutes. The mailing service itself waits 2 before it starts. */
const PURGE_POLLS = 180;

/**
 * Why the mailing service can't delete teams for us, asked before anything of
 * the school is touched; null when it can. Throws when it doesn't answer.
 */
export async function emailPurgeBlock(
  team: EmailTeam,
  options: EmailOptions,
): Promise<string | null> {
  const { config, fetcher, sleep } = options;
  try {
    await withRetries(() => getSendLitTeamPurge(team.remoteTeamId, { config, fetcher }), sleep);
    return null;
  } catch (error) {
    if (!(error instanceof SendLitApiError)) throw error;
    // Nobody asked to delete it so far.
    if (error.status === 404 && error.code === "team_purge_not_found") return null;
    if (error.status === 404) return "this SendLit can't delete teams yet: upgrade it";
    if (error.status === 403) {
      return "SENDLIT_ORGANIZATION_API_KEY may not delete teams: give it the teams:purge scope";
    }
    throw error;
  }
}

/**
 * Asks the mailing service to delete a school's team and all of its data. The
 * team stops sending at once; its data goes in the background. Returns whether
 * it is all gone. Asking again is safe.
 */
export async function requestEmailPurge(
  team: EmailTeam,
  options: EmailOptions,
): Promise<boolean> {
  const { config, fetcher, sleep } = options;
  try {
    const { status } = await withRetries(
      () => purgeSendLitTeam(team.remoteTeamId, team.externalId, { config, fetcher }),
      sleep,
    );
    return status === "completed";
  } catch (error) {
    // Only this 404 means the team is gone: a server without the route, or a
    // proxy, answers 404 too.
    if (
      error instanceof SendLitApiError &&
      error.status === 404 &&
      error.code === "team_not_found"
    ) {
      return true;
    }
    throw error;
  }
}

/** Waits until the data of a team given to `requestEmailPurge` is gone. */
export async function waitForEmailPurge(
  team: EmailTeam,
  options: EmailOptions & { log: (line: string) => void },
): Promise<void> {
  for (let poll = 0; poll < PURGE_POLLS; poll += 1) {
    if (await requestEmailPurge(team, options)) return;
    if (poll === 0) options.log("  mailing data: waiting for it to be deleted (at least 2 minutes)");
    await options.sleep(PURGE_POLL_MS);
  }
  throw new Error("the mailing service is still deleting the school's data");
}
