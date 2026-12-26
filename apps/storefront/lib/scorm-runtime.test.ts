import { describe, expect, it } from "bun:test";
import { createScormApis, prepareScormState, type ScormState } from "./scorm-runtime";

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

describe("prepareScormState", () => {
  const learner = { id: "lrn_1", name: "Ada Lovelace" };

  it("gives SCORM 1.2 and 2004 packages the learner's name and ID, without saving them", () => {
    const state: ScormState = { cmi: { core: { student_name: "Someone else" } } };
    prepareScormState(state, learner);
    const { api, api2004, saved } = setup(state);
    api.LMSInitialize();
    expect(api.LMSGetValue("cmi.core.student_name")).toBe("Ada Lovelace");
    expect(api.LMSGetValue("cmi.core.student_id")).toBe("lrn_1");
    expect(api2004.GetValue("cmi.learner_name")).toBe("Ada Lovelace");
    expect(api2004.GetValue("cmi.learner_id")).toBe("lrn_1");
    api.LMSCommit();
    expect(saved).toEqual([{}]);
  });

  it("starts afresh, and still works when the learner couldn't be loaded", () => {
    const state: ScormState = {};
    prepareScormState(state, null);
    expect(state).toEqual({
      cmi: {
        core: {
          entry: "ab-initio",
          lesson_mode: "normal",
          credit: "credit",
          lesson_status: "not attempted",
        },
        entry: "ab-initio",
        mode: "normal",
        credit: "credit",
        completion_status: "unknown",
      },
    });
  });

  it("resumes a saved attempt and keeps its status", () => {
    const state: ScormState = {
      cmi: {
        suspend_data: "page=3",
        completion_status: "incomplete",
        core: { lesson_status: "incomplete" },
      },
    };
    prepareScormState(state, learner);
    expect(state).toMatchObject({
      cmi: {
        entry: "resume",
        completion_status: "incomplete",
        core: { entry: "resume", lesson_status: "incomplete" },
      },
    });
  });
});
