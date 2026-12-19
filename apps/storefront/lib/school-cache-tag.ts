/** The cache tag every public API fetch for a school carries
 * (`getFromApi` in courselit-public.ts); clearing it refetches that school. */
export function schoolCacheTag(schoolId: string): string {
  return `school-${schoolId}`;
}
