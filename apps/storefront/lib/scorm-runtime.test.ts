import { describe, expect, it } from "bun:test";
import {
  createScormApis,
  prepareScormState,
  scormLaunchUrl,
  type ScormState,
} from "./scorm-runtime";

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

  it("doesn't complete a package that closes as suspended without a status", () => {
    const { api, saved } = setup({ cmi: { core: { lesson_status: "not attempted" } } });
    api.LMSInitialize();
    api.LMSSetValue("cmi.core.exit", "suspend");
    api.LMSFinish();
    expect(saved.at(-1)).toMatchObject({ "cmi.core.lesson_status": "incomplete" });
  });

  it("ignores the exit saved by an earlier session", () => {
    const { api, saved } = setup({
      cmi: { core: { lesson_status: "not attempted", exit: "suspend" } },
    });
    api.LMSInitialize();
    api.LMSFinish();
    expect(saved.at(-1)).toMatchObject({ "cmi.core.lesson_status": "completed" });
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

describe("scormLaunchUrl", () => {
  const content = "/api/scorm/products/p1/lessons/l1/content";

  it("escapes the file's path but keeps its query string and fragment", () => {
    expect(scormLaunchUrl("p1", "l1", "my course/start.html")).toBe(
      `${content}/my%20course/start.html`,
    );
    expect(scormLaunchUrl("p1", "l1", "start.html?content=intro&page=2#top")).toBe(
      `${content}/start.html?content=intro&page=2#top`,
    );
  });
});

describe("numeric values", () => {
  it("saves a page number or a score as the string SCORM and the API expect", () => {
    const { api, saved } = setup();
    api.LMSInitialize();
    expect(api.LMSSetValue("cmi.core.lesson_location", 3)).toBe("true");
    expect(api.LMSSetValue("cmi.core.score.raw", 0)).toBe("true");
    expect(api.LMSGetValue("cmi.core.lesson_location")).toBe("3");
    api.LMSCommit();
    expect(saved).toEqual([
      { "cmi.core.lesson_location": "3", "cmi.core.score.raw": "0" },
    ]);
  });
});

describe("collection counts", () => {
  it("answers 0 for an empty collection, in both versions", () => {
    const { api, api2004 } = setup();
    api2004.Initialize();
    for (const collection of [
      "cmi.objectives",
      "cmi.interactions",
      "cmi.comments_from_learner",
      "cmi.comments_from_lms",
      "cmi.interactions.0.objectives",
      "cmi.interactions.0.correct_responses",
    ]) {
      expect(api2004.GetValue(`${collection}._count`)).toBe("0");
      expect(api.LMSGetValue(`${collection}._count`)).toBe("0");
    }
  });

  it("counts entries as the package adds them, nested ones too", () => {
    const { api2004 } = setup();
    api2004.Initialize();
    for (let index = 0; index < 11; index += 1) {
      expect(api2004.GetValue("cmi.interactions._count")).toBe(String(index));
      api2004.SetValue(`cmi.interactions.${index}.id`, `q${index}`);
    }
    // Adding an entry keeps the ones before it.
    expect(api2004.GetValue("cmi.interactions.0.id")).toBe("q0");
    api2004.SetValue("cmi.interactions.0.correct_responses.0.pattern", "a");
    expect(api2004.GetValue("cmi.interactions.0.correct_responses._count")).toBe("1");
    expect(api2004.GetValue("cmi.interactions.1.correct_responses._count")).toBe("0");
  });

  it("keeps counting from saved entries, which come back keyed by index", () => {
    const { api } = setup({
      cmi: { interactions: { "0": { id: "q0" }, "1": { id: "q1" } } },
    });
    api.LMSInitialize();
    expect(api.LMSGetValue("cmi.interactions._count")).toBe("2");
    api.LMSSetValue("cmi.interactions.2.id", "q2");
    expect(api.LMSGetValue("cmi.interactions._count")).toBe("3");
  });

  it("counts only once the package has started", () => {
    expect(setup().api2004.GetValue("cmi.objectives._count")).toBe("");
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

  it("lists the manifest's objectives on a first attempt", () => {
    const state: ScormState = { cmi: {} };
    prepareScormState(state, learner, ["obj_rules", "obj_scoring"]);
    const { api2004 } = setup(state);
    api2004.Initialize();
    api2004.SetValue("cmi.objectives.1.score.scaled", "0.5");
    expect(api2004.GetValue("cmi.objectives._count")).toBe("2");
    expect(api2004.GetValue("cmi.objectives.0.id")).toBe("obj_rules");
    expect(api2004.GetValue("cmi.objectives.1.id")).toBe("obj_scoring");
  });

  it("lists the manifest's objectives, keeping what was saved for them", () => {
    const state: ScormState = {
      cmi: { objectives: { "1": { completion_status: "completed" } } },
    };
    prepareScormState(state, learner, ["obj_rules", "obj_scoring"]);
    const { api2004, saved } = setup(state);
    api2004.Initialize();
    expect(api2004.GetValue("cmi.objectives._count")).toBe("2");
    expect(api2004.GetValue("cmi.objectives.0.id")).toBe("obj_rules");
    expect(api2004.GetValue("cmi.objectives.1.id")).toBe("obj_scoring");
    expect(api2004.GetValue("cmi.objectives.1.completion_status")).toBe("completed");
    api2004.Commit();
    expect(saved).toEqual([{}]);
  });
});
