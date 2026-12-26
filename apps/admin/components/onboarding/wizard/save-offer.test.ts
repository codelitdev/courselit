import { afterEach, describe, expect, it } from "bun:test";
import { publishOffer, saveOffer } from "./api";
import { emptyWizardData, type OfferRefs, type WizardData } from "./flow";

type Call = { method: string; path: string; body: unknown };

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Answers the wizard's requests and records them. */
function mockApi(options: { sections?: Array<{ id: string }> } = {}): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    let json: unknown = {};
    if (path === "/api/v1/community") json = { id: "com_1" };
    else if (method === "POST" && path.endsWith("/plans"))
      json = { id: `plan_${calls.length}`, isDefault: false, kind: body.kind, status: "active" };
    else if (method === "GET" && path.endsWith("/sections"))
      json = { items: options.sections ?? [] };
    else if (method === "POST" && path.endsWith("/sections")) json = { id: "sec_new" };
    else if (method === "GET" && path.endsWith("/plans"))
      json = { items: [{ id: "plan_1", status: "active" }] };
    else if (path === "/api/v1/products" || path.startsWith("/api/v1/products/prd_1"))
      json = { id: "prd_1", slug: "wc" };
    return new Response(JSON.stringify(json), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return calls;
}

function community(over: Partial<WizardData> = {}): WizardData {
  const data = emptyWizardData({ currency: "USD" });
  return {
    ...data,
    offer: "community",
    community: { ...data.community, name: "Makers", description: "Share work" },
    ...over,
  };
}

const planCalls = (calls: Call[]) =>
  calls.filter((call) => call.path.includes("plan")).map((c) => `${c.method} ${c.path}`);

describe("saveOffer plans", () => {
  it("creates a one-time plan at the price when payments are connected", async () => {
    const calls = mockApi();
    const refs = await saveOffer(
      "sch_1",
      community({ price: "paid", amount: "20" }),
      () => undefined,
      { paymentsConnected: true },
    );
    const create = calls.find(
      (call) => call.method === "POST" && call.path === "/api/v1/communities/com_1/plans",
    );
    expect(create?.body).toMatchObject({ kind: "one_time", amountMinor: 2000, oneTimeAmount: 20 });
    expect(planCalls(calls)).toContain(
      `POST /api/v1/community-plans/${refs.planId}/default`,
    );
    expect(refs).toMatchObject({ planKind: "paid", planAmountMinor: 2000, planCurrency: "USD" });
  });

  it("saves a paid offer without a plan when payments are not connected", async () => {
    const calls = mockApi();
    const refs = await saveOffer(
      "sch_1",
      community({ price: "paid", amount: "20" }),
      () => undefined,
      { paymentsConnected: false },
    );
    expect(planCalls(calls)).toEqual([]);
    expect(refs.planId).toBeUndefined();
  });

  it("changes the price of the saved paid plan", async () => {
    const calls = mockApi();
    const existing: OfferRefs = {
      communityId: "com_1",
      planId: "plan_9",
      planKind: "paid",
      planAmountMinor: 2000,
      planCurrency: "USD",
    };
    const refs = await saveOffer(
      "sch_1",
      community({ price: "paid", amount: "30", refs: existing }),
      () => undefined,
      { paymentsConnected: true },
    );
    expect(planCalls(calls)).toEqual(["PATCH /api/v1/community-plans/plan_9"]);
    expect(refs.planAmountMinor).toBe(3000);
  });

  it("swaps a free plan for a paid one, and archives it when payments go away", async () => {
    let calls = mockApi();
    const refs = await saveOffer(
      "sch_1",
      community({
        price: "paid",
        amount: "20",
        refs: { communityId: "com_1", planId: "plan_free" },
      }),
      () => undefined,
      { paymentsConnected: true },
    );
    expect(planCalls(calls)[0]).toBe("POST /api/v1/community-plans/plan_free/archive");
    expect(refs.planKind).toBe("paid");

    calls = mockApi();
    const hidden = await saveOffer(
      "sch_1",
      community({ price: "paid", amount: "20", refs }),
      () => undefined,
      { paymentsConnected: false },
    );
    expect(planCalls(calls)).toEqual([`POST /api/v1/community-plans/${refs.planId}/archive`]);
    expect(hidden.planId).toBeUndefined();
  });

  it("creates a free plan for a free offer", async () => {
    const calls = mockApi();
    const refs = await saveOffer("sch_1", community(), () => undefined);
    expect(
      calls.find((call) => call.path === "/api/v1/communities/com_1/plans")?.body,
    ).toMatchObject({ kind: "free" });
    expect(refs.planKind).toBe("free");
  });
});

describe("publishOffer", () => {
  it("publishes a priced paid community and reports it", async () => {
    const calls = mockApi();
    const published = await publishOffer(
      "sch_1",
      community({
        price: "paid",
        refs: { communityId: "com_1", planId: "plan_1", planKind: "paid" },
      }),
    );
    expect(published).toBe(true);
    expect(calls.at(-1)).toMatchObject({
      method: "PATCH",
      path: "/api/v1/communities/com_1",
      body: { enabled: true },
    });
  });

  it("keeps a paid offer without a price hidden", async () => {
    const calls = mockApi();
    expect(
      await publishOffer("sch_1", community({ price: "paid", refs: { communityId: "com_1" } })),
    ).toBe(false);
    expect(calls).toEqual([]);
  });

  it("publishes a free course", async () => {
    const calls = mockApi();
    const data = emptyWizardData();
    const published = await publishOffer("sch_1", {
      ...data,
      offer: "course",
      refs: { productId: "prd_1" },
    });
    expect(published).toBe(true);
    expect(calls.at(-1)).toMatchObject({
      method: "PATCH",
      body: { status: "published", privacy: "public" },
    });
  });

  const failPublish = (reason: string) => {
    mockApi();
    const next = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "PATCH"
        ? Response.json({ message: "No", details: { reason } }, { status: 400 })
        : next(input, init)) as typeof fetch;
  };
  const freeCourse = {
    ...emptyWizardData(),
    offer: "course" as const,
    refs: { productId: "prd_1" },
  };

  it("leaves a course without a live lesson a draft (#1353)", async () => {
    failPublish("course_lessons_required");
    expect(await publishOffer("sch_1", freeCourse)).toBe(false);
  });

  it("leaves a download without files as a draft (#1393)", async () => {
    failPublish("download_files_required");
    expect(
      await publishOffer("sch_1", { ...freeCourse, offer: "download" as const }),
    ).toBe(false);
  });

  it("still fails for any other refusal", async () => {
    failPublish("payment_plan_required");
    await expect(publishOffer("sch_1", freeCourse)).rejects.toThrow("No");
  });

  it("reports nothing published when the offer was never saved", async () => {
    mockApi();
    expect(
      await publishOffer("sch_1", { ...emptyWizardData(), offer: "course", refs: {} }),
    ).toBe(false);
  });
});

function download(over: Partial<WizardData> = {}): WizardData {
  const data = emptyWizardData({ currency: "USD" });
  return {
    ...data,
    offer: "download",
    download: {
      title: "Palette guide",
      description: "Six colours",
      leadMagnet: false,
      files: [
        {
          id: "f1",
          name: "guide.pdf",
          size: 10,
          mediaId: "med_1",
          url: "https://cdn.test/guide.pdf",
          thumbnailUrl: null,
          mimeType: "application/pdf",
          status: "done",
          pct: 100,
        },
      ],
    },
    ...over,
  };
}

const productPatches = (calls: Call[]) =>
  calls
    .filter((call) => call.method === "PATCH" && call.path === "/api/v1/products/prd_1")
    .map((call) => call.body as Record<string, unknown>);

describe("saveOffer: free download for emails (#1013)", () => {
  it("turns the lead-magnet setting on only after its one free plan exists", async () => {
    const calls = mockApi();
    const data = download();
    const refs = await saveOffer(
      "sch_1",
      { ...data, download: { ...data.download, leadMagnet: true } },
      () => undefined,
    );
    const freePlan = calls.findIndex(
      (call) => call.method === "POST" && call.path === "/api/v1/products/prd_1/plans",
    );
    const turnedOn = calls.findIndex(
      (call) =>
        call.method === "PATCH" &&
        call.path === "/api/v1/products/prd_1" &&
        (call.body as { leadMagnet?: boolean }).leadMagnet === true,
    );
    expect(calls[freePlan]?.body).toMatchObject({ kind: "free" });
    expect(turnedOn).toBeGreaterThan(freePlan);
    // The first update leaves the setting alone: no plan exists yet.
    expect(productPatches(calls)[0]).not.toHaveProperty("leadMagnet");
    expect(refs.planKind).toBe("free");
  });

  it("turns it off for a plain download, before any plan changes", async () => {
    const calls = mockApi();
    await saveOffer("sch_1", download(), () => undefined);
    expect(productPatches(calls)[0]).toMatchObject({ leadMagnet: false });
    expect(productPatches(calls).some((body) => body.leadMagnet === true)).toBe(false);
  });

  it("turns it off before a paid download swaps its free plan for a price", async () => {
    const calls = mockApi();
    await saveOffer(
      "sch_1",
      download({
        price: "paid",
        amount: "9",
        refs: { productId: "prd_1", planId: "plan_free", planKind: "free" },
      }),
      () => undefined,
      { paymentsConnected: true },
    );
    const off = calls.findIndex(
      (call) =>
        call.method === "PATCH" &&
        (call.body as { leadMagnet?: boolean }).leadMagnet === false,
    );
    const archive = calls.findIndex((call) => call.path.endsWith("plan_free/archive"));
    expect(off).toBeGreaterThanOrEqual(0);
    expect(archive).toBeGreaterThan(off);
  });

  it("publishes it with the school", async () => {
    const calls = mockApi();
    const data = download({ refs: { productId: "prd_1", planId: "plan_1", planKind: "free" } });
    const published = await publishOffer("sch_1", {
      ...data,
      download: { ...data.download, leadMagnet: true },
    });
    expect(published).toBe(true);
    expect(calls.at(-1)).toMatchObject({ body: { status: "published", privacy: "public" } });
  });
});

describe("saveOffer: a download without files (#1393)", () => {
  it("saves the product and its plan, and publishes nothing", async () => {
    const calls = mockApi();
    const base = download();
    const refs = await saveOffer(
      "sch_1",
      { ...base, download: { ...base.download, files: [] } },
      () => undefined,
    );
    expect(refs).toMatchObject({ productId: "prd_1", planKind: "free" });
    expect(calls.some((call) => call.path.endsWith("/lessons"))).toBe(false);
    expect(JSON.stringify(calls)).not.toContain("published");
  });
});

describe("saveOffer: download files section (#1170)", () => {
  const lessonPosts = (calls: Call[]) =>
    calls.filter(
      (call) => call.method === "POST" && call.path === "/api/v1/products/prd_1/lessons",
    );
  const sectionPosts = (calls: Call[]) =>
    calls.filter((call) => call.method === "POST" && call.path.endsWith("/sections"));

  it("puts the files in the section the new download already has", async () => {
    const calls = mockApi({ sections: [{ id: "sec_first" }] });
    const refs = await saveOffer("sch_1", download(), () => undefined);
    expect(sectionPosts(calls)).toHaveLength(0);
    expect(lessonPosts(calls)[0]?.body).toMatchObject({ sectionId: "sec_first" });
    expect(refs.sectionId).toBe("sec_first");
  });

  it("creates a section only when the product has none", async () => {
    const calls = mockApi({ sections: [] });
    const refs = await saveOffer("sch_1", download(), () => undefined);
    expect(sectionPosts(calls)).toHaveLength(1);
    expect(lessonPosts(calls)[0]?.body).toMatchObject({ sectionId: "sec_new" });
    expect(refs.sectionId).toBe("sec_new");
  });
});
