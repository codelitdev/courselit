import { describe, expect, it } from "bun:test";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { addLiveDownloadFile } from "./test-download-files.js";
import { MemoryPaymentProvider } from "./test-payment-provider.js";

const PAID = { name: "Paid", kind: "one_time", type: "onetime", oneTimeAmount: 10 };

async function setUp() {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({
    clock,
    paymentProvider: new MemoryPaymentProvider(),
  });
  const world = await seedWorld(runtime, clock);
  const school = world.schoolA;
  const headers = { cookie: world.owner.sessionCookie, "x-school-id": school.publicId };
  const admin = (method: string, path: string, body?: unknown) =>
    dispatch(runtime, { method, path, headers, body });
  const created = await admin("POST", "/v1/products", {
    kind: "download",
    title: "Palette guide",
    leadMagnet: true,
  });
  expect(created.status).toBe(201);
  const productId = (created.body as { id: string }).id;
  await addLiveDownloadFile(runtime.db, clock, productId);
  expect(
    (await admin("PATCH", `/v1/products/${productId}`, { status: "published" })).status,
  ).toBe(200);
  const signUp = (email: string) =>
    dispatch(runtime, {
      method: "POST",
      path: `/v1/public/${school.publicId}/lead-magnets`,
      headers: {},
      body: { productId, email },
    });
  return { runtime, admin, productId, signUp };
}

const reason = (response: { body: unknown }) =>
  (response.body as { details?: { reason?: string } }).details?.reason;

describe.serial("lead magnets", () => {
  it("keep their one free plan until the switch goes off", async () => {
    const { runtime, admin, productId, signUp } = await setUp();
    try {
      const plans = `/v1/products/${productId}/plans`;
      const [free] = (
        (await admin("GET", plans)).body as { items: Array<{ id: string }> }
      ).items;

      const added = await admin("POST", plans, PAID);
      expect(added.status).toBe(409);
      expect(reason(added)).toBe("lead_magnet_needs_only_free_plan");
      const changed = await admin("PATCH", `/v1/plans/${free!.id}`, {
        kind: "one_time",
        type: "onetime",
        oneTimeAmount: 10,
      });
      expect(changed.status).toBe(409);
      expect(reason(changed)).toBe("lead_magnet_needs_only_free_plan");
      const renamed = await admin("PATCH", `/v1/plans/${free!.id}`, { name: "Gift" });
      expect(renamed.status).toBe(200);
      expect((await signUp("visitor@example.com")).status).toBe(200);

      await admin("PATCH", `/v1/products/${productId}`, { leadMagnet: false });
      expect((await admin("POST", plans, PAID)).status).toBe(201);
    } finally {
      await runtime.close();
    }
  });
});
