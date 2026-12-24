import { describe, expect, it } from "bun:test";
import { createScormApis, type ScormState } from "./scorm-runtime";

function setup(state: ScormState = { cmi: {} }) {
  const pendingUpdates = new Map<string, string>();
  const session = { current: false };
  const saved: Record<string, string>[] = [];
  const apis = createScormApis({
    state: { current: state },
    pendingUpdates,
    session,
    flush: () => {
      saved.push(Object.fromEntries(pendingUpdates));
      pendingUpdates.clear();
    },
    scheduleCommit: () => undefined,
  });
  return { ...apis, saved, session };
}

describe("SCORM runtime API", () => {
  it("answers LMSFinish with a string at once and saves the exit", () => {
    const { api, saved, session } = setup({ cmi: { core: { lesson_status: "not attempted" } } });
    api.LMSInitialize();
    expect(api.LMSFinish()).toBe("true");
    expect(saved).toEqual([
      { "cmi.core.lesson_status": "completed", "cmi.core.exit": "suspend" },
    ]);
    expect(session.current).toBe(false);
    expect(api.LMSSetValue("cmi.core.lesson_status", "failed")).toBe("false");
  });

  it("answers Terminate with a string at once and saves values not yet committed", () => {
    const { api2004, saved } = setup();
    api2004.Initialize();
    api2004.SetValue("cmi.completion_status", "completed");
    expect(api2004.Terminate()).toBe("true");
    expect(saved).toEqual([
      { "cmi.completion_status": "completed", "cmi.exit": "suspend" },
    ]);
  });

  it("keeps resume data of up to 64,000 characters", () => {
    const { api2004, saved } = setup();
    const data = "x".repeat(64_000);
    api2004.Initialize();
    expect(api2004.SetValue("cmi.suspend_data", data)).toBe("true");
    expect(api2004.GetValue("cmi.suspend_data")).toBe(data);
    api2004.Commit();
    expect(saved[0]?.["cmi.suspend_data"]).toBe(data);
  });
});
