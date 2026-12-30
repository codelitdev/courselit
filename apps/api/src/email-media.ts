import type { Clock } from "@codelitdev/platform";
import { and, eq, or } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { syncMediaReferencesForContent } from "./media.js";
import type { AppDb } from "./types.js";

const RESOURCE_TYPE = "email_content";

/**
 * Records which library files a school's email shows, so a file in use can't
 * be deleted from under an email that is still to go out or already sent.
 * `id` is an email of a broadcast or sequence (with its `sequenceId`), or a
 * template.
 */
export async function trackEmailMedia(
  db: AppDb,
  schoolId: string,
  email: { id: string; sequenceId?: string; content: unknown },
  clock: Clock,
): Promise<void> {
  await syncMediaReferencesForContent(
    db,
    {
      schoolId,
      resourceType: RESOURCE_TYPE,
      resourceInternalId: email.id,
      resourcePublicId: email.id,
      parentResourceId: email.sequenceId ?? null,
      values: [email.content],
    },
    clock,
  );
}

/** Forgets the files of a deleted email or template, or of every email of a
 * deleted broadcast or sequence. The files stay in the library. */
export async function releaseEmailMedia(
  db: AppDb,
  schoolId: string,
  id: string,
): Promise<void> {
  await db
    .delete(schema.mediaReferences)
    .where(
      and(
        eq(schema.mediaReferences.schoolId, schoolId),
        eq(schema.mediaReferences.resourceType, RESOURCE_TYPE),
        or(
          eq(schema.mediaReferences.resourceInternalId, id),
          eq(schema.mediaReferences.parentResourceInternalId, id),
        ),
      ),
    );
}
