/**
 * What to tell staff about a package with several activities, or null. The
 * learner's player opens one activity: the first in the manifest.
 */
export function scormActivitiesWarning(scoCount: unknown): string | null {
  if (typeof scoCount !== "number" || scoCount <= 1) return null;
  return `This package has ${scoCount} activities, but learners can only open the first one. Export the course as a single activity, or add a SCORM lesson for each activity.`;
}
