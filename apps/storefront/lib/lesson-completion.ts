/**
 * Why "Mark complete" was refused (section 5.4), as a key under the `course`
 * namespace's `completionErrors`: `t(`completionErrors.${error}`)`.
 */
export type LessonCompletionError =
  | "needToPass"
  | "scormIncomplete"
  | "liveSessionNotStarted"
  | "signIn"
  | "notYet"
  | "failed";

export function lessonCompletionError(
  status: number,
  reason: string | null,
): LessonCompletionError {
  if (reason === "need_to_pass") return "needToPass";
  if (reason === "scorm_content_incomplete") return "scormIncomplete";
  if (reason === "live_session_not_started") return "liveSessionNotStarted";
  if (status === 401) return "signIn";
  if (status === 403) return "notYet";
  return "failed";
}

export type LessonCompletionResult =
  | { ok: true; courseCompleted: boolean; certificateId: string | null }
  | { ok: false; status: number; error: LessonCompletionError };

/** Marks a lesson complete for the signed-in learner. */
export async function requestLessonCompletion(
  input: { lessonId: string; headers: (extra?: Record<string, string>) => HeadersInit },
  fetcher: typeof fetch = fetch,
): Promise<LessonCompletionResult> {
  try {
    const response = await fetcher(
      `/api/v1/learner/lessons/${encodeURIComponent(input.lessonId)}/complete`,
      {
        method: "POST",
        credentials: "include",
        headers: input.headers({ "content-type": "application/json" }),
        body: JSON.stringify({}),
      },
    );
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        details?: { reason?: string };
      } | null;
      return {
        ok: false,
        status: response.status,
        error: lessonCompletionError(response.status, body?.details?.reason ?? null),
      };
    }
    const body = (await response.json().catch(() => ({}))) as {
      courseCompleted?: boolean;
      certificateId?: string | null;
    };
    return {
      ok: true,
      courseCompleted: body.courseCompleted === true,
      certificateId: body.certificateId ?? null,
    };
  } catch {
    return { ok: false, status: 0, error: "failed" };
  }
}

/** Only course lessons are marked complete. A digital download's files are
 * not lessons to work through: there is no progress or certificate to earn. */
export function tracksLessonCompletion(kind: "course" | "download"): boolean {
  return kind === "course";
}
