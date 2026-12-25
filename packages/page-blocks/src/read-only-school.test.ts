import { describe, expect, it } from "bun:test";
import { refusedAsReadOnly } from "./read-only-school";

describe("refusedAsReadOnly (#1286)", () => {
  it("recognises a read-only school's refusal", async () => {
    const body = { code: "forbidden", details: { reason: "school_read_only" } };
    expect(await refusedAsReadOnly(Response.json(body, { status: 403 }))).toBe(true);
  });

  it("leaves every other failure alone", async () => {
    expect(await refusedAsReadOnly(Response.json({ code: "forbidden" }, { status: 403 }))).toBe(
      false,
    );
    expect(await refusedAsReadOnly(new Response("Bad gateway", { status: 502 }))).toBe(false);
  });
});
