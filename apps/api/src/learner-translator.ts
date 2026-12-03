import { createLearnerTranslator, type LearnerTranslator } from "@courselit/learner-i18n";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { AppDb } from "./types.js";

/**
 * A translator in the school's learner language, for learner emails and
 * in-app notifications. Callers that notify many learners for one event
 * resolve it once and reuse it. A missing school means English.
 */
export async function schoolLearnerTranslator(
  db: AppDb,
  schoolId: string,
): Promise<LearnerTranslator> {
  const [school] = await db
    .select({ locale: schema.schools.locale })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  return createLearnerTranslator(school?.locale);
}
