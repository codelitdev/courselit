import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";

class FakeElement {
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  setAttribute() {}
  appendChild(child: FakeElement) {
    child.parent = this;
    this.children.push(child);
  }
  remove() {
    const siblings = this.parent?.children;
    siblings?.splice(siblings.indexOf(this), 1);
  }
}

type RenderOptions = {
  size?: string;
  callback: (token: string) => void;
  "error-callback": () => void;
  "before-interactive-callback"?: () => void;
};

const original = {
  window: globalThis.window,
  document: globalThis.document,
  fetch: globalThis.fetch,
};
const body = new FakeElement();
let rendered: { container: FakeElement; options: RenderOptions } | null = null;

Object.assign(globalThis, {
  window: {
    setTimeout,
    clearTimeout,
    turnstile: {
      render(container: FakeElement, options: RenderOptions) {
        rendered = { container, options };
        return "widget";
      },
      remove() {},
    },
  },
  document: { body, createElement: () => new FakeElement() },
  fetch: mock(async () => Response.json({ provider: "turnstile", siteKey: "site" })),
});

const { CAPTCHA_ERROR_MESSAGE, captchaHeaders } = await import("./captcha");

afterAll(() => {
  Object.assign(globalThis, original);
});

async function widget() {
  while (!rendered) await new Promise((resolve) => setTimeout(resolve, 1));
  return rendered;
}

// Runs first: a loaded config is kept for the rest of the visit.
describe("captcha config", () => {
  it("asks again after the server failed to answer", async () => {
    const ok = globalThis.fetch;
    globalThis.fetch = mock(
      async () => new Response("", { status: 502 }),
    ) as unknown as typeof fetch;
    // The API has the last word, so a form can still be sent.
    expect(await captchaHeaders("login")).toEqual({});
    globalThis.fetch = ok;

    const headers = captchaHeaders("login");
    const shown = await Promise.race([widget(), Bun.sleep(200).then(() => null)]);
    expect(shown).not.toBeNull();
    shown!.options.callback("token");
    expect(await headers).toEqual({ "x-captcha-response": "token" });
  });
});

describe("captcha placement", () => {
  beforeEach(() => {
    rendered = null;
  });

  it("shows the checkbox inside the slot, spaced only when it is needed", async () => {
    const slot = new FakeElement();
    const headers = captchaHeaders("login", slot as unknown as HTMLElement);
    const { container, options } = await widget();

    expect(slot.children).toEqual([container]);
    expect(body.children).toEqual([]);
    expect(container.style).toEqual({});
    expect(options.size).toBe("flexible");

    options["before-interactive-callback"]?.();
    expect(container.style).toEqual({ marginBottom: "16px" });

    options.callback("token");
    expect(await headers).toEqual({ "x-captcha-response": "token" });
    expect(slot.children).toEqual([]);
  });

  it("empties the slot when the check fails, so it can be tried again", async () => {
    const slot = new FakeElement();
    const headers = captchaHeaders("login", slot as unknown as HTMLElement);
    (await widget()).options["error-callback"]();

    await expect(headers).rejects.toThrow(CAPTCHA_ERROR_MESSAGE);
    expect(slot.children).toEqual([]);
  });

  it("floats at the bottom of the screen without a slot", async () => {
    const headers = captchaHeaders("newsletter");
    const { container, options } = await widget();

    expect(body.children).toEqual([container]);
    expect(container.style.position).toBe("fixed");

    options.callback("token");
    await headers;
    expect(body.children).toEqual([]);
  });
});
