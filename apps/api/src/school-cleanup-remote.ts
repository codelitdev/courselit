import { MediaLitRequestError, type MediaPurgeClient } from "./media-lit-client.js";
import { isAssetOfMedia } from "./media.js";
import {
  archiveSendLitTeam,
  clearSendLitPostalAddress,
  deleteSendLitContact,
  deleteSendLitEventDefinition,
  deleteSendLitSegment,
  deleteSendLitSequence,
  deleteSendLitSignupForm,
  deleteSendLitTemplate,
  type FetchLike,
  listAllSendLitSequences,
  listSendLitContacts,
  listSendLitEventDefinitions,
  listSendLitSegments,
  listSendLitSignupForms,
  listSendLitTemplates,
  pauseSendLitSequence,
  rotateSendLitTeamKey,
  SendLitApiError,
  type SendLitConfig,
} from "./sendlit-client.js";
import { decryptIntegrationSecret } from "./utils/integration-secrets.js";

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

export type EmailTeam = {
  remoteTeamId: string | null;
  encryptedTeamKey: string | null;
};

export type EmailPurgeResult = {
  contacts: number;
  /** Sent broadcasts, which can't be deleted yet; their text stays. */
  sentBroadcastsLeft: number;
};

const CONTACT_CONCURRENCY = 5;

const isConflict = (error: unknown, reason: string) =>
  error instanceof SendLitApiError &&
  error.status === 409 &&
  (error.code === reason || error.detail === reason);

/**
 * Deletes what can be deleted in a school's mailing team, then archives it.
 * The mailing service keeps, until it can delete a whole team: sent broadcasts,
 * the log of single emails, delivery events and suppressed addresses.
 */
export async function purgeEmailTeam(
  integration: EmailTeam & { remoteTeamId: string },
  options: {
    config: SendLitConfig;
    fetcher?: FetchLike;
    sleep: (ms: number) => Promise<void>;
    log: (line: string) => void;
  },
): Promise<EmailPurgeResult> {
  const { sleep } = options;
  const teamId = integration.remoteTeamId;
  const client = { config: options.config, fetcher: options.fetcher };
  const request = <T>(run: () => Promise<T>) => withRetries(run, sleep);
  const unlessGone = async (run: () => Promise<unknown>) => {
    try {
      await request(run);
    } catch (error) {
      if (statusOf(error) !== 404) throw error;
    }
  };

  let key: string | null = null;
  try {
    key = integration.encryptedTeamKey
      ? decryptIntegrationSecret(integration.encryptedTeamKey)
      : null;
  } catch {
    // Sealed with a secret that has since changed: get a new key below.
  }
  if (key) {
    try {
      const current = key;
      await request(() => clearSendLitPostalAddress(current, client));
    } catch (error) {
      if (statusOf(error) !== 401) throw error;
      key = null;
    }
  }
  if (!key) {
    try {
      const created = await request(() =>
        rotateSendLitTeamKey(teamId, { name: "courselit-integration" }, client),
      );
      key = created.key;
    } catch (error) {
      // No such team any more.
      if (statusOf(error) === 404) return { contacts: 0, sentBroadcastsLeft: 0 };
      throw error;
    }
    const fresh = key;
    await request(() => clearSendLitPostalAddress(fresh, client));
  }
  const teamKey = key;

  // Sequences first: they stop sending, and nothing uses the rest after them.
  let sentBroadcastsLeft = 0;
  for (const type of ["sequence", "broadcast"] as const) {
    for (const { sequenceId } of await request(() =>
      listAllSendLitSequences(teamKey, type, client),
    )) {
      const remove = () => unlessGone(() => deleteSendLitSequence(teamKey, sequenceId, client));
      try {
        try {
          await remove();
        } catch (error) {
          if (!isConflict(error, "sequence_active")) throw error;
          await unlessGone(() => pauseSendLitSequence(teamKey, sequenceId, client));
          await remove();
        }
      } catch (error) {
        if (!isConflict(error, "broadcast_sent")) throw error;
        sentBroadcastsLeft += 1;
      }
    }
  }
  for (const { formId } of await request(() => listSendLitSignupForms(teamKey, client))) {
    await unlessGone(() => deleteSendLitSignupForm(teamKey, formId, client));
  }
  for (const { segmentId } of (await request(() => listSendLitSegments(teamKey, client))).items) {
    await unlessGone(() => deleteSendLitSegment(teamKey, segmentId, client));
  }
  for (const { templateId } of (await request(() => listSendLitTemplates(teamKey, {}, client)))
    .items) {
    await unlessGone(() => deleteSendLitTemplate(teamKey, templateId, client));
  }
  for (const { name } of await request(() => listSendLitEventDefinitions(teamKey, client))) {
    await unlessGone(() => deleteSendLitEventDefinition(teamKey, name, client));
  }

  let contacts = 0;
  for (;;) {
    // Always the first page: the contacts on it are gone by the next request.
    const { items } = await request(() =>
      listSendLitContacts(teamKey, { rowsPerPage: 50 }, client),
    );
    if (items.length === 0) break;
    const before = contacts;
    for (let index = 0; index < items.length; index += CONTACT_CONCURRENCY) {
      await Promise.all(
        items.slice(index, index + CONTACT_CONCURRENCY).map(async ({ contactId }) => {
          try {
            await request(() => deleteSendLitContact(teamKey, contactId, client));
            contacts += 1;
          } catch (error) {
            if (statusOf(error) !== 404) throw error;
          }
        }),
      );
    }
    if (contacts === before) throw new Error("email contacts are listed but can't be deleted");
    if (contacts % 500 === 0) options.log(`  email contacts: ${contacts} deleted`);
  }

  await unlessGone(() => archiveSendLitTeam(teamId, client));
  return { contacts, sentBroadcastsLeft };
}
