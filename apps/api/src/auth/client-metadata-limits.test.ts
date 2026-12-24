import { describe, expect, it } from "bun:test";
import { CLIENT_IP_HEADER } from "./api-key-throttle.js";
import { limitNewClientDiscovery, NEW_CLIENT_METADATA_LIMITS } from "./client-metadata-limits.js";
import { authCookieAdvancedOptions } from "./options.js";

type Discovery = Parameters<typeof limitNewClientDiscovery>[0];
type Context = Parameters<Discovery["resolve"]>[0];

function setup() {
  let at = 0;
  let resolved = 0;
  let hold: Promise<void> | null = null;
  const discovery = limitNewClientDiscovery(
    {
      id: "cimd",
      matches: () => true,
      resolve: async () => {
        resolved += 1;
        await hold;
        return null;
      },
    },
    () => at,
  );
  const ask = (address: string, url: string, existing: object | null = null) =>
    Promise.resolve(
      discovery.resolve(
        {
          headers: new Headers({ [CLIENT_IP_HEADER]: address }),
          context: { options: { advanced: authCookieAdvancedOptions("https://api.example.com") } },
        } as unknown as Context,
        url,
        existing as Parameters<Discovery["resolve"]>[2],
      ),
    ).then(
      () => "ok" as const,
      (error: { status?: string }) => error.status,
    );
  return {
    ask,
    advance: (ms: number) => {
      at += ms;
    },
    holdWith: (promise: Promise<void> | null) => {
      hold = promise;
    },
    resolvedCount: () => resolved,
  };
}

describe("limitNewClientDiscovery", () => {
  it("limits new clients per network address, for a minute", async () => {
    const t = setup();
    for (let n = 0; n < NEW_CLIENT_METADATA_LIMITS.perAddress; n += 1) {
      expect(await t.ask("203.0.113.1", `https://a${n}.example/client`)).toBe("ok");
    }
    expect(await t.ask("203.0.113.1", "https://b.example/client")).toBe("TOO_MANY_REQUESTS");
    expect(await t.ask("203.0.113.2", "https://b.example/client")).toBe("ok");
    t.advance(61_000);
    expect(await t.ask("203.0.113.1", "https://b.example/client")).toBe("ok");
  });

  it("never holds back a client that is already stored", async () => {
    const t = setup();
    for (let n = 0; n < NEW_CLIENT_METADATA_LIMITS.perOrigin; n += 1) {
      await t.ask(`203.0.113.${n}`, `https://app.example/${n}`);
    }
    expect(await t.ask("203.0.113.99", "https://app.example/new")).toBe("TOO_MANY_REQUESTS");
    const before = t.resolvedCount();
    expect(await t.ask("203.0.113.99", "https://app.example/client", { clientId: "x" })).toBe("ok");
    expect(t.resolvedCount()).toBe(before + 1);
  });

  it("limits lookups that run at the same time, and frees the slot afterwards", async () => {
    const t = setup();
    let release = () => {};
    t.holdWith(new Promise((resolve) => { release = resolve; }));
    const running = Array.from({ length: NEW_CLIENT_METADATA_LIMITS.activePerOrigin }, (_, n) =>
      t.ask(`203.0.113.${n}`, `https://slow.example/${n}`),
    );
    expect(await t.ask("203.0.113.50", "https://slow.example/next")).toBe("TOO_MANY_REQUESTS");
    release();
    await Promise.all(running);
    expect(await t.ask("203.0.113.50", "https://slow.example/next")).toBe("ok");
  });
});
