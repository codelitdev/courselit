import { describe, expect, it } from "bun:test";
import { emailActionBody, savedEmailAction } from "./sequence-email-action";

describe("the tag action of a sequence email", () => {
  const vip = { actionType: "tag:add", actionData: { tag: "vip" } };

  it("stays off after No action is saved and the page reloads", () => {
    const saved = { ...vip, ...emailActionBody({ ...vip, actionType: null }) };
    expect(saved.actionData).toEqual({});
    expect(savedEmailAction(saved)).toEqual({ actionType: null, actionData: null });
  });

  it("keeps a chosen action", () => {
    expect(emailActionBody(vip)).toEqual(vip);
    expect(savedEmailAction(vip)).toEqual(vip);
  });
});
