import { afterEach, describe, expect, it, mock } from "bun:test";
import { base64ToBytes, requestContactDataExport } from "./contact-data-export";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return calls;
}

describe("requestContactDataExport", () => {
  it("asks for a zip of one contact in one school and decodes it", async () => {
    const calls = stubFetch(200, {
      format: "zip",
      fileName: "learner-data-cnt_1-2026-01-01.zip",
      contentType: "application/zip",
      contentBase64: Buffer.from([80, 75, 3, 4]).toString("base64"),
    });
    const file = await requestContactDataExport("sch_1", "cnt_1");
    expect(calls[0]!.url).toBe("/api/v1/contacts/cnt_1/data-export");
    expect(calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ format: "zip" });
    expect((calls[0]!.init.headers as Record<string, string>)["x-school-id"]).toBe(
      "sch_1",
    );
    expect(file.fileName).toBe("learner-data-cnt_1-2026-01-01.zip");
    expect([...file.bytes]).toEqual([80, 75, 3, 4]);
  });

  it("says when the permission is missing", async () => {
    stubFetch(403, { code: "forbidden" });
    await expect(requestContactDataExport("sch_1", "cnt_1")).rejects.toThrow(
      /permission/,
    );
  });

  it("fails clearly on any other error", async () => {
    stubFetch(500, {});
    await expect(requestContactDataExport("sch_1", "cnt_1")).rejects.toThrow(
      /Unable to export/,
    );
  });
});

describe("base64ToBytes", () => {
  it("round-trips binary data", () => {
    const bytes = new Uint8Array([0, 255, 128, 1]);
    expect([...base64ToBytes(Buffer.from(bytes).toString("base64"))]).toEqual([
      0, 255, 128, 1,
    ]);
  });
});
