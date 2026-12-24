import { eq } from "drizzle-orm";
import * as schema from "../db/schema/index.js";

/**
 * Limits a mapping lookup to records imported into one school. A whole-school
 * import passes its school, so a record can only refer to that school's own
 * records. The one-collection import scripts read several schools at once and
 * pass none.
 */
export function mappedInSchool(schoolId: string | undefined) {
  return schoolId ? eq(schema.migrationMappings.schoolId, schoolId) : undefined;
}
