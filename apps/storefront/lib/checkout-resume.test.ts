import { describe, expect, it } from "bun:test";
import { paymentLeftUnfinished, planToRestartWith, resumeStep } from "./checkout-resume";

describe("paymentLeftUnfinished", () => {
  it("is only a pending payment the learner didn't submit", () => {
    expect(paymentLeftUnfinished("pending", false)).toBe(true);
    expect(paymentLeftUnfinished("pending", true)).toBe(false);
    expect(paymentLeftUnfinished("paid", false)).toBe(false);
    expect(paymentLeftUnfinished("failed", false)).toBe(false);
  });
});

describe("resumeStep", () => {
  const ok = (body: unknown) => resumeStep({ ok: true, status: 201, body });
  const refused = (status: number, reason?: string) =>
    resumeStep({ ok: false, status, body: { details: { reason } } });

  it("opens the same payment again while it is unpaid", () => {
    expect(ok({ status: "pending", checkoutUrl: "https://pay.test" })).toBe("pay");
    expect(ok({ status: "pending", checkoutData: { orderId: "o" } })).toBe("pay");
  });

  it("never sends a learner who has paid back to the payment page", () => {
    for (const status of ["paid", "trial_started", "refunded", "failed"]) {
      expect(ok({ status, checkoutUrl: "https://pay.test" })).toBe("refresh");
    }
    expect(refused(409, "already_member")).toBe("refresh");
  });

  it("starts again when the plan changed or the checkout expired", () => {
    expect(refused(409, "idempotency_key_reused")).toBe("restart");
    expect(refused(404)).toBe("restart");
  });

  it("reports anything else", () => {
    expect(ok({ status: "pending" })).toBe("error");
    expect(refused(409, "checkout_in_progress")).toBe("error");
    expect(resumeStep({ ok: false, status: 500, body: null })).toBe("error");
  });
});

describe("planToRestartWith", () => {
  it("keeps the plan, else takes the default, else the first", () => {
    const plans = [{ id: "a" }, { id: "b", isDefault: true }];
    expect(planToRestartWith(plans, "a")?.id).toBe("a");
    expect(planToRestartWith(plans, "gone")?.id).toBe("b");
    expect(planToRestartWith([{ id: "c" }], "gone")?.id).toBe("c");
    expect(planToRestartWith([], "gone")).toBeNull();
  });
});
