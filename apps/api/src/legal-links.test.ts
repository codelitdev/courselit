import { afterEach, expect, it } from "bun:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createExpressApp } from "./express-app.js";
import { createPgliteRuntime } from "./runtime.js";

const original = {
  TERMS_URL: process.env.TERMS_URL,
  PRIVACY_URL: process.env.PRIVACY_URL,
};

afterEach(() => {
  for (const [name, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

it("links the configured terms and privacy pages on the hosted sign-in page", async () => {
  const runtime = await createPgliteRuntime({});
  async function hostedPage() {
    const app = createExpressApp(runtime);
    const server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, () => resolve(listening));
    });
    try {
      const { port } = server.address() as AddressInfo;
      return await (await fetch(`http://127.0.0.1:${port}/oauth/login`)).text();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
  try {
    process.env.TERMS_URL = "https://school.example/terms";
    process.env.PRIVACY_URL = "https://school.example/privacy";
    const page = await hostedPage();
    expect(page).toContain('href="https://school.example/terms"');
    expect(page).toContain('href="https://school.example/privacy"');

    // A self-hosted install without its own pages shows no notice.
    process.env.TERMS_URL = " ";
    delete process.env.PRIVACY_URL;
    expect(await hostedPage()).not.toContain("By continuing");
  } finally {
    await runtime.close();
  }
}, 60_000);
