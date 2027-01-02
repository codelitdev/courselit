import { SCORM_VALUE_MAX_LENGTH } from "@courselit/api-contract/scorm";

export type ScormState = Record<string, unknown>;

/** Where the player opens a package: its launch file, with the query string or
 * fragment the manifest gives it. */
export function scormLaunchUrl(
  productId: string,
  lessonId: string,
  launchUrl: string,
): string {
  const end = launchUrl.search(/[?#]/);
  const file = end === -1 ? launchUrl : launchUrl.slice(0, end);
  const path = file.split("/").filter(Boolean).map(encodeURIComponent).join("/");
  const suffix = end === -1 ? "" : launchUrl.slice(end);
  return `/api/scorm/products/${encodeURIComponent(productId)}/lessons/${encodeURIComponent(lessonId)}/content/${path}${suffix}`;
}

function isUnsafeKey(key: string) {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

export function getNestedValue(state: ScormState, path: string): unknown {
  return path.split(".").reduce<unknown>((current, key) => {
    if (isUnsafeKey(key) || !current || typeof current !== "object") return undefined;
    return (current as Record<string, unknown>)[key];
  }, state);
}

/** How many entries a collection such as `cmi.objectives` has. */
function collectionCount(state: ScormState, collection: string): number {
  const entries = getNestedValue(state, collection);
  if (!entries || typeof entries !== "object") return 0;
  return Object.keys(entries).reduce(
    (count, key) => (/^\d+$/.test(key) ? Math.max(count, Number(key) + 1) : count),
    0,
  );
}

export function setNestedValue(state: ScormState, path: string, value: string) {
  const parts = path.split(".");
  if (parts.length === 0 || parts.some(isUnsafeKey)) return false;
  let current: Record<string, unknown> = state;
  for (const part of parts.slice(0, -1)) {
    // Collections are objects keyed by index, as the API stores them.
    if (!current[part] || typeof current[part] !== "object") current[part] = {};
    current = current[part] as Record<string, unknown>;
  }
  current[parts[parts.length - 1]!] = value;
  return true;
}

/** Fills in what the player tells a package about this launch and the learner,
 * under both the SCORM 1.2 and the SCORM 2004 names. None of it is saved.
 * `objectives` are the IDs its manifest declares: SCORM 2004 packages look them
 * up in `cmi.objectives` instead of adding them. */
export function prepareScormState(
  state: ScormState,
  learner: { id: string; name: string } | null,
  objectives: string[] = [],
) {
  const hasSuspend = Boolean(
    getNestedValue(state, "cmi.suspend_data") ??
      getNestedValue(state, "cmi.core.suspend_data"),
  );
  const entry = hasSuspend ? "resume" : "ab-initio";
  setNestedValue(state, "cmi.core.entry", entry);
  setNestedValue(state, "cmi.core.lesson_mode", "normal");
  setNestedValue(state, "cmi.core.credit", "credit");
  setNestedValue(state, "cmi.entry", entry);
  setNestedValue(state, "cmi.mode", "normal");
  setNestedValue(state, "cmi.credit", "credit");
  if (!getNestedValue(state, "cmi.core.lesson_status")) {
    setNestedValue(state, "cmi.core.lesson_status", "not attempted");
  }
  if (!getNestedValue(state, "cmi.completion_status")) {
    setNestedValue(state, "cmi.completion_status", "unknown");
  }
  for (const [index, id] of objectives.entries()) {
    const element = `cmi.objectives.${index}.id`;
    if (!getNestedValue(state, element)) setNestedValue(state, element, id);
  }
  if (learner) {
    setNestedValue(state, "cmi.core.student_id", learner.id);
    setNestedValue(state, "cmi.core.student_name", learner.name);
    setNestedValue(state, "cmi.learner_id", learner.id);
    setNestedValue(state, "cmi.learner_name", learner.name);
  }
}

/**
 * The objects a SCORM package looks for on the page that opened it: `API` for
 * SCORM 1.2 and `API_1484_11` for SCORM 2004. Every call must answer with a
 * string at once, so saving happens in the background.
 */
export function createScormApis({
  state,
  pendingUpdates,
  session,
  flush,
  scheduleCommit,
}: {
  /** A ref: the saved state is loaded again when the lesson changes. */
  state: { current: ScormState };
  pendingUpdates: Map<string, string>;
  session: { current: boolean };
  flush: () => void;
  scheduleCommit: () => void;
}) {
  /** The package said in this session that the learner will come back to it. */
  let suspended = false;
  const initialize = () => {
    session.current = true;
    suspended = false;
    return "true";
  };
  const getValue = (element: string) => {
    if (!session.current) return "";
    if (element.endsWith("._count")) {
      return String(collectionCount(state.current, element.slice(0, -"._count".length)));
    }
    const value = getNestedValue(state.current, element);
    return value === undefined || value === null ? "" : String(value);
  };
  const setValue = (element: string, value: unknown) => {
    if (!session.current) return "false";
    // Packages also pass numbers, such as a page number or a score. SCORM values
    // are strings, and the API refuses anything else.
    let safeValue = String(value ?? "");
    if (element === "cmi.suspend_data" || element === "cmi.core.suspend_data") {
      safeValue = safeValue.slice(0, SCORM_VALUE_MAX_LENGTH);
    }
    if (!setNestedValue(state.current, element, safeValue)) return "false";
    if (element === "cmi.core.exit") suspended = safeValue === "suspend";
    pendingUpdates.set(element, safeValue);
    scheduleCommit();
    return "true";
  };
  const commit = () => {
    flush();
    return "true";
  };
  const finish = (exitElement: "cmi.core.exit" | "cmi.exit") => {
    setNestedValue(state.current, exitElement, "suspend");
    pendingUpdates.set(exitElement, "suspend");
    flush();
    session.current = false;
    return "true";
  };
  return {
    api: {
      LMSInitialize: initialize,
      LMSGetValue: getValue,
      LMSSetValue: setValue,
      LMSCommit: commit,
      LMSFinish: () => {
        // SCORM 1.2 counts a package that closes without a status as completed,
        // but not one that closes saying the learner isn't finished.
        if (getNestedValue(state.current, "cmi.core.lesson_status") === "not attempted") {
          const status = suspended ? "incomplete" : "completed";
          setNestedValue(state.current, "cmi.core.lesson_status", status);
          pendingUpdates.set("cmi.core.lesson_status", status);
        }
        return finish("cmi.core.exit");
      },
      LMSGetLastError: () => "0",
      LMSGetErrorString: () => "",
      LMSGetDiagnostic: () => "",
    },
    api2004: {
      Initialize: initialize,
      GetValue: getValue,
      SetValue: setValue,
      Commit: commit,
      Terminate: () => finish("cmi.exit"),
      GetLastError: () => "0",
      GetErrorString: () => "",
      GetDiagnostic: () => "",
    },
  };
}
