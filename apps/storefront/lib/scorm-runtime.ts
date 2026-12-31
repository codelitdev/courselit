import { SCORM_VALUE_MAX_LENGTH } from "@courselit/api-contract/scorm";

export type ScormState = Record<string, unknown>;

function isUnsafeKey(key: string) {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

export function getNestedValue(state: ScormState, path: string): unknown {
  return path.split(".").reduce<unknown>((current, key) => {
    if (isUnsafeKey(key) || !current || typeof current !== "object") return undefined;
    return (current as Record<string, unknown>)[key];
  }, state);
}

export function setNestedValue(state: ScormState, path: string, value: string) {
  const parts = path.split(".");
  if (parts.length === 0 || parts.some(isUnsafeKey)) return false;
  let current: Record<string, unknown> = state;
  for (const [index, part] of parts.slice(0, -1).entries()) {
    const next = current[part];
    if (!next || typeof next !== "object" || Array.isArray(next)) {
      current[part] = /^\d+$/.test(parts[index + 1]!) ? [] : {};
    }
    current = current[part] as Record<string, unknown>;
  }
  current[parts[parts.length - 1]!] = value;
  return true;
}

/** Fills in what the player tells a package about this launch and the learner,
 * under both the SCORM 1.2 and the SCORM 2004 names. None of it is saved. */
export function prepareScormState(
  state: ScormState,
  learner: { id: string; name: string } | null,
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
  const initialize = () => {
    session.current = true;
    return "true";
  };
  const getValue = (element: string) => {
    if (!session.current) return "";
    const value = getNestedValue(state.current, element);
    return value === undefined || value === null ? "" : String(value);
  };
  const setValue = (element: string, value: string) => {
    if (!session.current) return "false";
    let safeValue = value;
    if (element === "cmi.suspend_data" || element === "cmi.core.suspend_data") {
      safeValue = value.slice(0, SCORM_VALUE_MAX_LENGTH);
    }
    if (!setNestedValue(state.current, element, safeValue)) return "false";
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
        if (getNestedValue(state.current, "cmi.core.lesson_status") === "not attempted") {
          setNestedValue(state.current, "cmi.core.lesson_status", "completed");
          pendingUpdates.set("cmi.core.lesson_status", "completed");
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
