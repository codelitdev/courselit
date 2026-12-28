import { describe, expect, it } from "bun:test";
import { saveEmailContent } from "./email-content-save";

/** A mail service that, like the real one, takes a broadcast's subject only
 * from its title. */
function fakeApi(fail: (path: string) => Response | null = () => null) {
  const state = { subject: "Spring sale", bodies: [] as Record<string, unknown>[] };
  const schoolFetch = async (path: string, init?: RequestInit) => {
    const failure = fail(path);
    if (failure) return failure;
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    state.bodies.push(body);
    if (typeof body.title === "string") state.subject = body.title;
    return new Response("{}");
  };
  return { state, schoolFetch };
}

const broadcast = {
  type: "broadcast" as const,
  sequenceId: "seq_1",
  emailId: "e1",
  subject: "Spring sale",
  content: { content: [] },
};

describe("saveEmailContent", () => {
  it("sends a broadcast with the last subject saved, also when it was changed back", async () => {
    const { state, schoolFetch } = fakeApi();
    await saveEmailContent(schoolFetch, { ...broadcast, subject: "Spring sale 50%" });
    expect(state.subject).toBe("Spring sale 50%");
    await saveEmailContent(schoolFetch, broadcast);
    expect(state.subject).toBe("Spring sale");
  });

  it("fails when the subject wasn't saved", async () => {
    const { schoolFetch } = fakeApi((path) =>
      path.includes("/emails/") ? null : new Response("busy", { status: 503 }),
    );
    expect(saveEmailContent(schoolFetch, broadcast)).rejects.toThrow("the subject isn't");
  });

  it("refuses a broadcast subject too long to be its title, before saving anything", async () => {
    const { state, schoolFetch } = fakeApi();
    expect(
      saveEmailContent(schoolFetch, { ...broadcast, subject: "x".repeat(201) }),
    ).rejects.toThrow("200 characters");
    expect(state.bodies).toHaveLength(0);
  });

  it("gives the reason the content was refused", async () => {
    const { schoolFetch } = fakeApi(() =>
      Response.json(
        { message: "Validation failed", details: { reason: "A button or link has no address." } },
        { status: 400 },
      ),
    );
    expect(saveEmailContent(schoolFetch, broadcast)).rejects.toThrow(
      "A button or link has no address.",
    );
  });

  it("leaves a sequence's title and publishing alone", async () => {
    const { state, schoolFetch } = fakeApi();
    await saveEmailContent(schoolFetch, { ...broadcast, type: "sequence" });
    expect(state.bodies).toEqual([{ subject: "Spring sale", content: { content: [] } }]);
  });
});
