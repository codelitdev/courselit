import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { type Clock, uuidv7 } from "@codelitdev/platform";
import {
  type CodeSnippet,
  type ContactCookieConsent,
  type CookieConsentSettings,
  type CookieConsentSnapshot,
  MCP_HIGH_IMPACT_OPERATIONS,
  mcpOperationRisk,
  type PublicCookieConsent,
  updateCookieConsentSettingsBodySchema,
} from "@courselit/api-contract";
import { and, eq } from "drizzle-orm";
import { CLIENT_IP_HEADER } from "./auth/api-key-throttle.js";
import {
  anonymizeIp,
  applyCookieBannerPatch,
  COOKIE_CONSENT_RATE_LIMIT,
  type CookieConsentState,
  consentDecisionIsConsistent,
  cookieCategoriesInUse,
  cookieConsentRetentionCutoff,
  cookieConsentSettingsDto,
  cookieConsentSnapshot,
  cookieServicesByCategory,
  nextCookieConsentRevision,
  normalizeConsentCategories,
  pruneCookieConsentRecords,
  publicCookieConsentFor,
} from "./cookie-consent.js";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { collectLearnerData } from "./learner-data-export.js";
import { eraseLearnerAccount } from "./learner-erasure.js";
import { createPgliteRuntime, type Runtime } from "./runtime.js";
import { type SeededWorld, seedWorld } from "./seed.js";
import { signInLearner } from "./test-learner-auth.js";

const GA = `<script async src="https://www.googletagmanager.com/gtag/js?id=G-1"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());</script>`;

const PIXEL = `<script>!function(f){f.fbq=function(){}}(window);fbq('init','1');</script>`;

let snippetCount = 0;
function snippet(
  name: string,
  code: string,
  category: CodeSnippet["category"],
  location: CodeSnippet["location"] = "head",
): CodeSnippet {
  snippetCount += 1;
  return { id: `snp_test${snippetCount}`, name, code, location, category };
}

function state(overrides: Partial<CookieConsentState> = {}): CookieConsentState {
  return {
    locale: "en",
    codeSnippets: [],
    cookieConsentEnabled: true,
    cookieBanner: {},
    cookieConsentRevision: 0,
    ...overrides,
  };
}

describe("cookie categories in use", () => {
  it("reads tagged markup with aliases and gates only untagged loading elements", () => {
    const snippets = (code: string) => [snippet("Tag", code, "analytics")];
    expect(
      cookieCategoriesInUse(
        snippets(`<script type="text/plain" data-category="statistics" data-src="https://x.test/a.js"></script>
         <iframe data-category='ads' data-src="https://y.test"></iframe>
         <div data-category=functional></div>`),
      ),
    ).toEqual(["preferences", "analytics", "marketing"]);
    // Inline styles, meta tags and same-site links are never gated.
    expect(
      cookieCategoriesInUse(
        snippets(
          `<style>body{}</style><meta name="x" content="y"><link rel="icon" href="/favicon.ico">`,
        ),
      ),
    ).toEqual([]);
    expect(
      cookieCategoriesInUse(
        snippets(`<link rel="stylesheet" href="https://fonts.googleapis.com/css">`),
      ),
    ).toEqual(["analytics"]);
    // Comments and text inside scripts are not markup.
    expect(
      cookieCategoriesInUse([
        snippet(
          "Mixed",
          `<!-- <script data-category="marketing"></script> --><script type="text/plain" data-category="statistics">var s='<img src=x data-category="marketing">';</script>`,
          "preferences",
        ),
      ]),
    ).toEqual(["analytics"]);
  });

  it("unions the snippets' categories, plus tagged categories, without necessary", () => {
    expect(
      cookieCategoriesInUse([
        snippet("Google Analytics", GA, "analytics"),
        snippet("Meta Pixel", PIXEL, "marketing", "body"),
      ]),
    ).toEqual(["analytics", "marketing"]);
    expect(
      cookieCategoriesInUse([
        snippet("Stripe", GA, "necessary"),
        snippet(
          "Tagged",
          `<script type="text/plain" data-category="!marketing">x()</script>`,
          "preferences",
        ),
      ]),
    ).toEqual(["marketing"]);
    expect(cookieCategoriesInUse([snippet("Empty", "  ", "analytics")])).toEqual([]);
  });

  it("lists each category's services from the snippet names, in order, once each", () => {
    expect(
      cookieServicesByCategory([
        snippet("Google Analytics", GA, "analytics"),
        snippet("PostHog", "<script>posthog()</script>", "analytics", "body"),
        snippet("Google Analytics", "<script>again()</script>", "analytics"),
        snippet("Meta Pixel", PIXEL, "marketing"),
        // Necessary code isn't listed, nor tagged markup's unknown vendor.
        snippet("Stripe", "<script>stripe()</script>", "necessary"),
        snippet(
          "Tagged only",
          `<script type="text/plain" data-category="preferences">x()</script>`,
          "preferences",
        ),
      ]),
    ).toEqual({ analytics: "Google Analytics, PostHog", marketing: "Meta Pixel" });
  });
});

describe("cookie banner revisions", () => {
  const ga = snippet("Google Analytics", GA, "analytics");
  const withGa = state({ codeSnippets: [ga] });

  it("snapshots the banner with defaults as nulls, derived services and the privacy page as the default link", () => {
    expect(cookieConsentSnapshot(withGa)).toEqual({
      locale: "en",
      title: null,
      description: null,
      policyUrl: "/privacy",
      categories: [
        { id: "analytics", description: null, services: "Google Analytics" },
      ],
    });
  });

  it("bumps only when what the banner shows changes", () => {
    const first = cookieConsentSnapshot(withGa);
    expect(
      nextCookieConsentRevision({ current: 0, currentSnapshot: null, snapshot: first }),
    ).toBe(1);
    // Different code, same name and category; or moved to the body.
    for (const same of [
      state({ codeSnippets: [{ ...ga, code: "<script>other()</script>" }] }),
      state({ codeSnippets: [{ ...ga, location: "body" }] }),
      // Necessary code adds nothing to the banner.
      state({ codeSnippets: [ga, snippet("Stripe", GA, "necessary")] }),
    ]) {
      expect(
        nextCookieConsentRevision({
          current: 1,
          currentSnapshot: first,
          snapshot: cookieConsentSnapshot(same),
        }),
      ).toBe(1);
    }
    for (const changed of [
      // A category comes into use.
      state({ codeSnippets: [ga, snippet("Meta Pixel", PIXEL, "marketing")] }),
      // A category goes out of use while another stays.
      state({ codeSnippets: [{ ...ga, category: "marketing" }] }),
      // A rename changes the services listed.
      state({ codeSnippets: [{ ...ga, name: "GA4" }] }),
      // Another snippet joins the same category's services.
      state({
        codeSnippets: [ga, snippet("PostHog", "<script>p()</script>", "analytics")],
      }),
      state({ codeSnippets: [ga], cookieBanner: { title: "Cookies" } }),
      state({ codeSnippets: [ga], cookieBanner: { policyUrl: "/cookies" } }),
      state({
        codeSnippets: [ga],
        cookieBanner: { categories: { analytics: { description: "Stats" } } },
      }),
      state({ codeSnippets: [ga], locale: "de" }),
    ]) {
      expect(
        nextCookieConsentRevision({
          current: 1,
          currentSnapshot: first,
          snapshot: cookieConsentSnapshot(changed),
        }),
      ).toBe(2);
    }
    // Text for a category that isn't in use isn't shown.
    expect(
      nextCookieConsentRevision({
        current: 1,
        currentSnapshot: first,
        snapshot: cookieConsentSnapshot(
          state({
            codeSnippets: [ga],
            cookieBanner: { categories: { preferences: { description: "x" } } },
          }),
        ),
      }),
    ).toBe(1);
    // Nothing to gate: no banner, no revision.
    expect(
      nextCookieConsentRevision({
        current: 1,
        currentSnapshot: first,
        snapshot: cookieConsentSnapshot(state()),
      }),
    ).toBe(1);
  });

  it("applies a settings patch, with null and blank text restoring the default", () => {
    const stored = { title: "Old", categories: { analytics: { description: "Old" } } };
    expect(
      applyCookieBannerPatch(stored, {
        title: null,
        description: "  Hi  ",
        categories: {
          analytics: { description: " " },
          marketing: { description: "Ads" },
        },
      }),
    ).toEqual({ description: "Hi", categories: { marketing: { description: "Ads" } } });
    expect(applyCookieBannerPatch({}, { enabled: false })).toEqual({});
  });

  it("no longer accepts services in the banner settings", () => {
    expect(
      updateCookieConsentSettingsBodySchema.safeParse({
        categories: { analytics: { services: "Google Analytics" } },
      }).success,
    ).toBe(false);
  });

  it("shows the derived services in the settings, read-only", () => {
    const dto = cookieConsentSettingsDto(
      state({ codeSnippets: [ga, snippet("Meta Pixel", PIXEL, "marketing")] }),
      true,
    );
    expect(dto.categoriesInUse).toEqual(["analytics", "marketing"]);
    expect(dto.categories.analytics.services).toBe("Google Analytics");
    expect(dto.categories.marketing.services).toBe("Meta Pixel");
    expect(dto.categories.preferences.services).toBeNull();
  });

  it("gives the public no categories while the code is the owner's alone", () => {
    const both = state({
      codeSnippets: [ga, snippet("Meta Pixel", PIXEL, "marketing", "body")],
    });
    const visible = publicCookieConsentFor(both, {
      codeVisible: true,
      privacyPublished: true,
    });
    expect(visible.categories).toEqual([
      { id: "analytics", description: null, services: "Google Analytics" },
      { id: "marketing", description: null, services: "Meta Pixel" },
    ]);
    expect(visible.policyUrl).toBe("/privacy");
    const hidden = publicCookieConsentFor(both, {
      codeVisible: false,
      privacyPublished: false,
    });
    expect(hidden.categories).toEqual([]);
    // The default link is left out while the privacy page isn't published.
    expect(hidden.policyUrl).toBeNull();
    expect(
      publicCookieConsentFor(
        state({
          codeSnippets: [ga],
          cookieBanner: { policyUrl: "https://x.test/p" },
        }),
        { codeVisible: true, privacyPublished: false },
      ).policyUrl,
    ).toBe("https://x.test/p");
  });
});

describe("consent log helpers", () => {
  it("anonymizes IPv4 and IPv6 addresses as Cookiebot does", () => {
    expect(anonymizeIp("203.0.113.77")).toBe("203.0.0.0");
    expect(anonymizeIp("2001:db8:85a3:8d3:1319:8a2e:370:7348")).toBe("2001:db8::");
    expect(anonymizeIp("2001:db8::1")).toBe("2001:db8::");
    expect(anonymizeIp("::1")).toBe("0:0::");
    expect(anonymizeIp("::ffff:198.51.100.9")).toBe("198.51.0.0");
    expect(anonymizeIp("fe80::1%eth0")).toBe("fe80:0::");
    expect(anonymizeIp("not-an-ip")).toBeNull();
    expect(anonymizeIp("")).toBeNull();
    expect(anonymizeIp(null)).toBeNull();
  });

  it("stores accepted categories with necessary first and checks them against the action", () => {
    expect(normalizeConsentCategories(["marketing", "analytics", "marketing"])).toEqual(
      ["necessary", "analytics", "marketing"],
    );
    const listed = ["analytics", "marketing"] as const;
    expect(
      consentDecisionIsConsistent(
        { action: "reject_all", categories: ["necessary"] },
        listed,
      ),
    ).toBe(true);
    expect(
      consentDecisionIsConsistent(
        { action: "reject_all", categories: ["necessary", "analytics"] },
        listed,
      ),
    ).toBe(false);
    expect(
      consentDecisionIsConsistent(
        { action: "accept_all", categories: ["necessary", "analytics"] },
        listed,
      ),
    ).toBe(false);
    expect(
      consentDecisionIsConsistent(
        { action: "custom", categories: ["necessary", "analytics"] },
        listed,
      ),
    ).toBe(true);
  });

  it("keeps entries for 12 months", () => {
    expect(
      cookieConsentRetentionCutoff(new Date("2026-03-15T10:00:00Z")).toISOString(),
    ).toBe("2025-03-15T10:00:00.000Z");
  });
});

describe("the MCP tools for cookie consent", () => {
  it("confirms banner changes and reads the log without confirmation", () => {
    expect(MCP_HIGH_IMPACT_OPERATIONS.has("updateCookieConsentSettings")).toBe(true);
    expect(mcpOperationRisk("updateCookieConsentSettings", "PATCH")).toBe(
      "destructive",
    );
    expect(mcpOperationRisk("getCookieConsentSettings", "GET")).toBe("read");
    expect(mcpOperationRisk("listContactCookieConsents", "GET")).toBe("read");
  });
});

// ---------------------------------------------------------------------------
// Through the API
// ---------------------------------------------------------------------------

function movableClock(start: string): Clock & { advance(ms: number): void } {
  let at = new Date(start).getTime();
  return {
    now: () => new Date(at),
    advance(ms: number) {
      at += ms;
    },
  };
}

let clock: ReturnType<typeof movableClock>;
let runtime: Runtime;
let world: SeededWorld;

const CONSENT_A = "6f1c2a8e-3b4d-4c5e-9f60-718293a4b5c6";
const CONSENT_B = "0a1b2c3d-4e5f-4a6b-8c7d-8e9fa0b1c2d3";

beforeAll(async () => {
  clock = movableClock("2026-03-01T00:00:00.000Z");
  runtime = await createPgliteRuntime({ clock, billingMode: "cloud" });
  world = await seedWorld(runtime, clock);
});

afterAll(async () => {
  await runtime.close();
});

const owner = (publicId = world.schoolA.publicId) => ({
  cookie: world.owner.sessionCookie,
  "x-school-id": publicId,
});

async function saveCode(
  codeSnippets: Array<Omit<CodeSnippet, "id"> & { id?: string }>,
  publicId = world.schoolA.publicId,
) {
  const response = await dispatch(runtime, {
    method: "PATCH",
    path: "/v1/school/code-injection",
    headers: owner(publicId),
    body: { codeSnippets },
  });
  expect(response.status).toBe(200);
  return (response.body as { codeSnippets: CodeSnippet[] }).codeSnippets;
}

async function settings(publicId = world.schoolA.publicId) {
  const response = await dispatch(runtime, {
    method: "GET",
    path: "/v1/school/cookie-consent",
    headers: owner(publicId),
  });
  expect(response.status).toBe(200);
  return response.body as CookieConsentSettings;
}

async function publicSettings(publicId = world.schoolA.publicId) {
  return (
    await dispatch(runtime, {
      method: "GET",
      path: `/v1/public/${publicId}/site/settings`,
      headers: {},
    })
  ).body as {
    codeSnippets: CodeSnippet[];
    cookieConsent: PublicCookieConsent;
  };
}

function record(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  publicId = world.schoolA.publicId,
) {
  return dispatch(runtime, {
    method: "POST",
    path: "/v1/learner/site/cookie-consent",
    headers: {
      "x-school-id": publicId,
      [CLIENT_IP_HEADER]: "203.0.113.77",
      "user-agent": "TestBrowser/1.0",
      ...headers,
    },
    body,
  });
}

async function learner(email: string, publicId = world.schoolA.publicId) {
  const signedIn = await signInLearner(
    runtime.db,
    { email, schoolPublicId: publicId },
    clock,
    "req_test",
  );
  if (!signedIn.ok) throw new Error("sign-in failed");
  const [account] = await runtime.db
    .select()
    .from(schema.schoolAccounts)
    .where(
      and(
        eq(schema.schoolAccounts.email, email),
        eq(
          schema.schoolAccounts.schoolId,
          publicId === world.schoolA.publicId ? world.schoolA.id : world.schoolB.id,
        ),
      ),
    )
    .limit(1);
  return {
    cookie: `courselit.learner.session=${signedIn.token}`,
    accountId: account!.id,
    publicId: account!.publicId,
  };
}

async function entries(consentId: string) {
  return runtime.db
    .select()
    .from(schema.cookieConsentLog)
    .where(eq(schema.cookieConsentLog.consentId, consentId));
}

describe.serial("cookie consent through the API", () => {
  beforeEach(async () => {
    await runtime.db.delete(schema.rateLimitEvents);
  });

  it("starts with no snippets, no categories and no revision", async () => {
    const code = (
      await dispatch(runtime, {
        method: "GET",
        path: "/v1/school/code-injection",
        headers: owner(),
      })
    ).body as Record<string, unknown>;
    expect(code).toEqual({ codeSnippets: [] });
    const initial = await settings();
    expect(initial).toMatchObject({
      enabled: true,
      revision: 0,
      title: null,
      policyUrl: null,
      categoriesInUse: [],
    });
    expect((await publicSettings()).cookieConsent.categories).toEqual([]);
  });

  it("validates snippets and assigns ids, replacing the whole list in order", async () => {
    const patch = (body: unknown) =>
      dispatch(runtime, {
        method: "PATCH",
        path: "/v1/school/code-injection",
        headers: owner(),
        body,
      });
    const valid = {
      name: "Chat",
      code: "<div>hi</div>",
      location: "body",
      category: "necessary",
    };
    for (const body of [
      {},
      { codeSnippets: [{ ...valid, name: "  " }] },
      { codeSnippets: [{ ...valid, code: "   " }] },
      { codeSnippets: [{ ...valid, location: "footer" }] },
      { codeSnippets: [{ ...valid, category: "essential" }] },
      {
        codeSnippets: [
          { ...valid, id: "a" },
          { ...valid, id: "a" },
        ],
      },
      { codeSnippets: Array.from({ length: 31 }, () => valid) },
      { codeSnippets: [valid], codeInjectionHead: "<script></script>" },
    ]) {
      expect((await patch(body)).status).toBe(400);
    }
    const saved = await saveCode([
      { ...valid, name: "  Chat  " } as Omit<CodeSnippet, "id">,
      { ...valid, id: "my-own-id", name: "Second" } as CodeSnippet,
    ]);
    expect(saved.map((s) => s.name)).toEqual(["Chat", "Second"]);
    expect(saved[0]!.id).toMatch(/^snp_[0-9a-f]{32}$/);
    expect(saved[1]!.id).toBe("my-own-id");
    // Necessary code needs no consent: still no banner.
    expect((await settings()).revision).toBe(0);
    // An update replaces the list; the order given is kept.
    const reordered = await saveCode([saved[1]!, saved[0]!]);
    expect(reordered.map((s) => s.id)).toEqual(["my-own-id", saved[0]!.id]);
    expect(await saveCode([])).toEqual([]);
  });

  it("bumps the revision as categories, services and text change, keeping a snapshot of each", async () => {
    const [first] = await saveCode([
      { name: "GA", code: GA, location: "head", category: "analytics" },
    ]);
    expect((await settings()).revision).toBe(1);
    // Same name and category, different code or location: no new revision.
    await saveCode([{ ...first!, code: `${GA}<script>more()</script>` }]);
    await saveCode([{ ...first!, location: "body" }]);
    expect((await settings()).revision).toBe(1);
    // A rename changes the services the banner lists.
    await saveCode([{ ...first!, name: "Google Analytics" }]);
    const afterRename = await settings();
    expect(afterRename.revision).toBe(2);
    expect(afterRename.categoriesInUse).toEqual(["analytics"]);
    expect(afterRename.categories.analytics.services).toBe("Google Analytics");

    // Services are no longer something the owner types.
    const services = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/school/cookie-consent",
      headers: owner(),
      body: { categories: { analytics: { services: "Typed" } } },
    });
    expect(services.status).toBe(400);
    const updated = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/school/cookie-consent",
      headers: owner(),
      body: { title: "We use cookies" },
    });
    expect(updated.status).toBe(200);
    expect((updated.body as CookieConsentSettings).revision).toBe(3);
    // Turning the banner off and on shows nothing different.
    for (const enabled of [false, true]) {
      const toggled = await dispatch(runtime, {
        method: "PATCH",
        path: "/v1/school/cookie-consent",
        headers: owner(),
        body: { enabled },
      });
      expect((toggled.body as CookieConsentSettings).enabled).toBe(enabled);
      expect((toggled.body as CookieConsentSettings).revision).toBe(3);
    }

    const revisions = await runtime.db
      .select()
      .from(schema.cookieConsentRevisions)
      .where(eq(schema.cookieConsentRevisions.schoolId, world.schoolA.id));
    expect(revisions.map((r) => r.revision).sort()).toEqual([1, 2, 3]);
    expect(revisions.find((r) => r.revision === 1)!.snapshot.categories).toEqual([
      { id: "analytics", description: null, services: "GA" },
    ]);
    const latest = revisions.find((r) => r.revision === 3)!.snapshot;
    expect(latest).toEqual({
      locale: "en",
      title: "We use cookies",
      description: null,
      policyUrl: "/privacy",
      categories: [
        { id: "analytics", description: null, services: "Google Analytics" },
      ],
    });

    const pub = await publicSettings();
    expect(pub.codeSnippets).toEqual([
      {
        id: first!.id,
        name: "Google Analytics",
        code: GA,
        location: "head",
        category: "analytics",
      },
    ]);
    expect(pub.cookieConsent).toMatchObject({
      enabled: true,
      revision: 3,
      title: "We use cookies",
      categories: [
        { id: "analytics", description: null, services: "Google Analytics" },
      ],
    });
  });

  it("bumps the revision when the school's language changes the default text", async () => {
    const changed = await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/schools/${world.schoolA.publicId}`,
      headers: owner(),
      body: { locale: "de" },
    });
    expect(changed.status).toBe(200);
    expect((await settings()).revision).toBe(4);
    await dispatch(runtime, {
      method: "PATCH",
      path: `/v1/schools/${world.schoolA.publicId}`,
      headers: owner(),
      body: { locale: "en" },
    });
    expect((await settings()).revision).toBe(5);
  });

  it("refuses unsafe policy links and settings changes without school:write", async () => {
    const unsafe = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/school/cookie-consent",
      headers: owner(),
      body: { policyUrl: "javascript:alert(1)" },
    });
    expect(unsafe.status).toBe(400);
    const empty = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/school/cookie-consent",
      headers: owner(),
      body: {},
    });
    expect(empty.status).toBe(400);
    const outsider = await dispatch(runtime, {
      method: "PATCH",
      path: "/v1/school/cookie-consent",
      headers: {
        cookie: world.outsider.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: { title: "Hijacked" },
    });
    expect(outsider.status).toBeGreaterThanOrEqual(401);
    expect(outsider.status).toBeLessThan(405);
  });

  it("records an anonymous decision with an anonymized address and the browser", async () => {
    const response = await record({
      consentId: CONSENT_A,
      revision: 5,
      categories: ["analytics"],
      action: "accept_all",
    });
    expect(response.status).toBe(204);
    const [entry] = await entries(CONSENT_A);
    expect(entry).toMatchObject({
      schoolId: world.schoolA.id,
      schoolAccountId: null,
      revision: 5,
      categories: ["necessary", "analytics"],
      action: "accept_all",
      anonymizedIp: "203.0.0.0",
      userAgent: "TestBrowser/1.0",
    });
  });

  it("validates the body, the revision and the action", async () => {
    const bad = [
      { consentId: "not-a-uuid", revision: 5, categories: [], action: "reject_all" },
      { consentId: CONSENT_A, revision: 5, categories: ["cookies"], action: "custom" },
      { consentId: CONSENT_A, revision: 5, categories: [], action: "maybe" },
      { consentId: CONSENT_A, revision: 5, categories: [], action: "custom", extra: 1 },
    ];
    for (const body of bad) expect((await record(body)).status).toBe(400);
    const unknown = await record({
      consentId: CONSENT_A,
      revision: 99,
      categories: [],
      action: "reject_all",
    });
    expect(unknown.status).toBe(400);
    expect((unknown.body as { details?: { reason?: string } }).details?.reason).toBe(
      "unknown_revision",
    );
    const inconsistent = await record({
      consentId: CONSENT_A,
      revision: 5,
      categories: ["analytics"],
      action: "reject_all",
    });
    expect(inconsistent.status).toBe(400);
    // Another school's revision numbers mean nothing here.
    expect(
      (
        await record(
          { consentId: CONSENT_A, revision: 5, categories: [], action: "reject_all" },
          {},
          world.schoolB.publicId,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await record(
          { consentId: CONSENT_A, revision: 5, categories: [], action: "reject_all" },
          { "x-school-id": "" },
        )
      ).status,
    ).toBe(400);
  });

  it("rate-limits decisions by address", async () => {
    const body = {
      consentId: CONSENT_B,
      revision: 5,
      categories: [],
      action: "reject_all",
    };
    const headers = { [CLIENT_IP_HEADER]: "198.51.100.1" };
    for (let i = 0; i < COOKIE_CONSENT_RATE_LIMIT; i += 1) {
      expect((await record(body, headers)).status).toBe(204);
    }
    expect((await record(body, headers)).status).toBe(429);
    // Another address is unaffected.
    expect((await record(body, { [CLIENT_IP_HEADER]: "198.51.100.2" })).status).toBe(
      204,
    );
    await runtime.db
      .delete(schema.cookieConsentLog)
      .where(eq(schema.cookieConsentLog.consentId, CONSENT_B));
  });

  it("attaches a signed-in learner, and links their earlier anonymous decisions", async () => {
    const consentId = "11111111-2222-4333-8444-555555555555";
    await record({ consentId, revision: 5, categories: [], action: "reject_all" });
    const alice = await learner("alice-consent@example.com");
    const signedIn = await record(
      { consentId, revision: 5, categories: ["analytics"], action: "custom" },
      { cookie: alice.cookie },
    );
    expect(signedIn.status).toBe(204);
    const rows = await entries(consentId);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.schoolAccountId === alice.accountId)).toBe(true);
  });

  it("links only this school's unlinked entries with the learner's own consent id", async () => {
    // An anonymous decision, one already linked to someone else, one with
    // another consent id, and one at another school with the same id.
    await record({
      consentId: CONSENT_A,
      revision: 5,
      categories: [],
      action: "reject_all",
    });
    const bob = await learner("bob-consent@example.com");
    const carol = await learner("carol-consent@example.com");
    await record(
      { consentId: CONSENT_A, revision: 5, categories: [], action: "reject_all" },
      { cookie: carol.cookie },
    );
    // Carol's own decision linked the earlier anonymous ones too.
    const carolRows = (await entries(CONSENT_A)).filter(
      (row) => row.schoolAccountId === carol.accountId,
    );
    expect(carolRows.length).toBe(3);

    await saveCode(
      [
        { name: "Google Analytics", code: GA, location: "head", category: "analytics" },
        { name: "Meta Pixel", code: PIXEL, location: "body", category: "marketing" },
      ],
      world.schoolB.publicId,
    );
    const schoolBRevision = (await settings(world.schoolB.publicId)).revision;
    expect(schoolBRevision).toBe(1);
    await record(
      { consentId: CONSENT_A, revision: 1, categories: [], action: "reject_all" },
      {},
      world.schoolB.publicId,
    );
    const otherId = "99999999-8888-4777-8666-555555555555";
    await record({
      consentId: otherId,
      revision: 5,
      categories: [],
      action: "reject_all",
    });

    const linked = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/site/cookie-consent/link",
      headers: { cookie: bob.cookie, "x-school-id": world.schoolA.publicId },
      body: { consentId: CONSENT_A },
    });
    expect(linked.status).toBe(200);
    expect(linked.body).toEqual({ linked: 0 });
    expect(
      (await entries(CONSENT_A)).filter((row) => row.schoolAccountId === bob.accountId),
    ).toHaveLength(0);

    // A fresh anonymous entry is claimed; the other school's isn't.
    await record({
      consentId: CONSENT_A,
      revision: 5,
      categories: [],
      action: "reject_all",
    });
    const claimed = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/site/cookie-consent/link",
      headers: { cookie: bob.cookie, "x-school-id": world.schoolA.publicId },
      body: { consentId: CONSENT_A },
    });
    expect(claimed.body).toEqual({ linked: 1 });
    const schoolBRow = (await entries(CONSENT_A)).find(
      (row) => row.schoolId === world.schoolB.id,
    );
    expect(schoolBRow?.schoolAccountId).toBeNull();
    expect((await entries(otherId))[0]?.schoolAccountId).toBeNull();
  });

  it("needs a learner session to link, and a valid consent id", async () => {
    const anonymous = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/site/cookie-consent/link",
      headers: { "x-school-id": world.schoolA.publicId },
      body: { consentId: CONSENT_A },
    });
    expect(anonymous.status).toBe(401);
    const dave = await learner("dave-consent@example.com");
    const invalid = await dispatch(runtime, {
      method: "POST",
      path: "/v1/learner/site/cookie-consent/link",
      headers: { cookie: dave.cookie, "x-school-id": world.schoolA.publicId },
      body: { consentId: "guess" },
    });
    expect(invalid.status).toBe(400);
  });

  it("lists a contact's decisions with the wording shown, newest first", async () => {
    const erin = await learner("erin-consent@example.com");
    const consentId = "22222222-3333-4444-8555-666666666666";
    await record(
      { consentId, revision: 5, categories: [], action: "reject_all" },
      { cookie: erin.cookie },
    );
    clock.advance(1000);
    await record(
      { consentId, revision: 5, categories: ["analytics"], action: "accept_all" },
      { cookie: erin.cookie },
    );
    const response = await dispatch(runtime, {
      method: "GET",
      path: `/v1/contacts/${erin.publicId}/cookie-consents`,
      headers: owner(),
    });
    expect(response.status).toBe(200);
    const items = (response.body as { items: ContactCookieConsent[] }).items;
    expect(items.map((item) => item.action)).toEqual(["accept_all", "reject_all"]);
    expect(items[0]!.shown?.title).toBe("We use cookies");
    // The wording kept with the decision includes the services derived from
    // the snippet names at that revision.
    expect(items[0]!.shown?.categories).toEqual([
      { id: "analytics", description: null, services: "Google Analytics" },
    ]);
    expect(items[0]!.anonymizedIp).toBe("203.0.0.0");

    const missing = await dispatch(runtime, {
      method: "GET",
      path: "/v1/contacts/cnt_missing/cookie-consents",
      headers: owner(),
    });
    expect(missing.status).toBe(404);
    // Another school's admin can't read them.
    const otherSchool = await dispatch(runtime, {
      method: "GET",
      path: `/v1/contacts/${erin.publicId}/cookie-consents`,
      headers: owner(world.schoolB.publicId),
    });
    expect(otherSchool.status).toBe(404);
  });

  it("puts the owner's banner on the owner-only code during a trial", async () => {
    // School B has no plan with code injection in the seed: a trial.
    await runtime.db.insert(schema.schoolTrials).values({
      id: uuidv7(clock),
      userId: "trial-user",
      normalizedEmail: "trial@example.com",
      schoolId: world.schoolB.id,
      startedAt: clock.now(),
      endsAt: new Date(clock.now().getTime() + 14 * 86_400_000),
    });
    const pub = await publicSettings(world.schoolB.publicId);
    expect(pub.cookieConsent.categories).toEqual([]);
    const signedIn = await signInLearner(
      runtime.db,
      { email: "owner@example.com", schoolPublicId: world.schoolB.publicId },
      clock,
      "req_test",
    );
    if (!signedIn.ok) throw new Error("sign-in failed");
    const own = await dispatch(runtime, {
      method: "GET",
      path: "/v1/learner/site/code-injection",
      headers: {
        cookie: `courselit.learner.session=${signedIn.token}`,
        "x-school-id": world.schoolB.publicId,
      },
    });
    expect(own.status).toBe(200);
    const body = own.body as {
      codeSnippets: CodeSnippet[];
      cookieConsent: PublicCookieConsent;
    };
    expect(body.codeSnippets.map((s) => [s.name, s.location, s.category])).toEqual([
      ["Google Analytics", "head", "analytics"],
      ["Meta Pixel", "body", "marketing"],
    ]);
    expect(body.cookieConsent.revision).toBe(1);
    expect(body.cookieConsent.categories).toEqual([
      { id: "analytics", description: null, services: "Google Analytics" },
      { id: "marketing", description: null, services: "Meta Pixel" },
    ]);
  });

  it("puts a learner's decisions, with the wording shown, in their data export", async () => {
    const gina = await learner("gina-consent@example.com");
    const consentId = "55555555-6666-4777-8888-999999999999";
    await record(
      { consentId, revision: 5, categories: ["analytics"], action: "accept_all" },
      { cookie: gina.cookie },
    );
    const [account] = await runtime.db
      .select()
      .from(schema.schoolAccounts)
      .where(eq(schema.schoolAccounts.id, gina.accountId));
    const data = await collectLearnerData(
      runtime.db,
      { schoolId: world.schoolA.id, account: account!, mail: null },
      clock,
    );
    expect(data.sections.cookieConsents).toEqual([
      {
        consentId,
        action: "accept_all",
        categories: ["necessary", "analytics"],
        revision: 5,
        shown: expect.objectContaining({ title: "We use cookies" }),
        anonymizedIp: "203.0.0.0",
        userAgent: "TestBrowser/1.0",
        at: expect.any(String),
      },
    ]);
  });

  it("keeps a learner's decisions as anonymous entries when they are erased", async () => {
    const frank = await learner("frank-consent@example.com");
    const consentId = "33333333-4444-4555-8666-777777777777";
    await record(
      { consentId, revision: 5, categories: [], action: "reject_all" },
      { cookie: frank.cookie },
    );
    await runtime.db.transaction(async (tx) =>
      eraseLearnerAccount(
        tx as never,
        { schoolId: world.schoolA.id, schoolAccountId: frank.accountId },
        clock,
      ),
    );
    const rows = await entries(consentId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ schoolAccountId: null, anonymizedIp: "203.0.0.0" });
  });

  it("deletes entries after 12 months and then the snapshots nothing points at", async () => {
    const schoolId = world.schoolA.id;
    const old = new Date("2025-01-01T00:00:00.000Z");
    // An old revision with only an old entry, and an old revision nobody used.
    await runtime.db.insert(schema.cookieConsentRevisions).values([
      {
        id: uuidv7(clock),
        schoolId,
        revision: 100,
        snapshot: snapshotStub(),
        createdAt: old,
      },
      {
        id: uuidv7(clock),
        schoolId,
        revision: 101,
        snapshot: snapshotStub(),
        createdAt: old,
      },
    ]);
    await runtime.db.insert(schema.cookieConsentLog).values({
      id: uuidv7(clock),
      schoolId,
      consentId: "44444444-5555-4666-8777-888888888888",
      revision: 100,
      categories: ["necessary"],
      action: "reject_all",
      createdAt: old,
    });
    const before = await runtime.db.select().from(schema.cookieConsentLog);
    const result = await pruneCookieConsentRecords(runtime.db, clock);
    expect(result.entries).toBe(1);
    const after = await runtime.db.select().from(schema.cookieConsentLog);
    expect(after.length).toBe(before.length - 1);
    const revisions = (
      await runtime.db
        .select({ revision: schema.cookieConsentRevisions.revision })
        .from(schema.cookieConsentRevisions)
        .where(eq(schema.cookieConsentRevisions.schoolId, schoolId))
    ).map((r) => r.revision);
    expect(revisions).not.toContain(100);
    expect(revisions).not.toContain(101);
    // The current revision, which entries also point at, stays; the
    // replaced ones are only a moment old and get a day's grace.
    expect(revisions).toContain(5);
    expect(revisions).toContain(1);

    clock.advance(2 * 24 * 60 * 60 * 1000);
    await pruneCookieConsentRecords(runtime.db, clock);
    const later = (
      await runtime.db
        .select({ revision: schema.cookieConsentRevisions.revision })
        .from(schema.cookieConsentRevisions)
        .where(eq(schema.cookieConsentRevisions.schoolId, schoolId))
    ).map((r) => r.revision);
    expect(later).toEqual([5]);
    // School B's current revision stays though it is old and unused.
    const schoolB = await runtime.db
      .select({ revision: schema.cookieConsentRevisions.revision })
      .from(schema.cookieConsentRevisions)
      .where(eq(schema.cookieConsentRevisions.schoolId, world.schoolB.id));
    expect(schoolB.map((r) => r.revision)).toEqual([1]);
  });
});

function snapshotStub(): CookieConsentSnapshot {
  return {
    locale: "en",
    title: null,
    description: null,
    policyUrl: "/privacy",
    categories: [],
  };
}
