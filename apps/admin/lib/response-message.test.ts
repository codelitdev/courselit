import { describe, expect, it } from "bun:test";
import { responseMessage } from "./response-message";

const reasons = { media_in_use: "Only unused media can be deleted." };
const refused = (status: number, body: unknown) =>
  responseMessage(Response.json(body, { status }), "Unable to delete.", reasons);

describe("responseMessage", () => {
  it("says why the API refused", async () => {
    expect(
      await refused(409, { message: "Conflict.", details: { reason: "media_in_use" } }),
    ).toBe("Only unused media can be deleted.");
    expect(await refused(403, { message: "You can't do that." })).toBe("You can't do that.");
    expect(
      await refused(409, { message: "Conflict.", details: { reason: "constructor" } }),
    ).toBe("Conflict.");
  });

  it("falls back when there is nothing useful to show", async () => {
    expect(await refused(500, { message: "Internal server error" })).toBe("Unable to delete.");
    expect(await refused(400, null)).toBe("Unable to delete.");
    expect(
      await responseMessage(new Response("<html>", { status: 502 }), "Unable to delete."),
    ).toBe("Unable to delete.");
  });
});
