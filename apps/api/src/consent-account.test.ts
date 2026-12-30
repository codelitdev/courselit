import { expect, it } from "bun:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { connectAppProblem } from "./consent-account.js";
import * as schema from "./db/schema/index.js";
import { createExpressApp } from "./express-app.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";

it("asks an account without a school to switch before it connects an app", async () => {
  const clock = freezeRuntimeClock(new Date());
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const app = createExpressApp(runtime);
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const { port } = server.address() as AddressInfo;
  const consentPage = async (cookie: string) =>
    await (
      await fetch(
        `http://127.0.0.1:${port}/oauth/consent?client_id=unknown-client&scope=data%3Aread`,
        { headers: { cookie } },
      )
    ).text();
  try {
    const owner = await consentPage(world.owner.sessionCookie);
    expect(owner).toContain(world.owner.email);
    expect(owner).toContain('id="allow"');

    const outsider = await consentPage(world.outsider.sessionCookie);
    expect(outsider).toContain(world.outsider.email);
    expect(outsider).toContain("on any school&#39;s team");
    expect(outsider).toContain("Use a different account");
    expect(outsider).not.toContain('id="allow"');

    // Only a cloud account can always create a school of its own.
    const problem = (billingMode: "cloud" | "oss", userId = world.outsider.id) =>
      connectAppProblem({ ...runtime, billingMode }, userId);
    expect((await problem("oss"))?.link).toBeUndefined();
    expect((await problem("cloud"))?.link).toEqual({
      label: "Create a school",
      url: `${runtime.auth.webOrigin}/`,
    });

    await runtime.db
      .delete(schema.selectedSchools)
      .where(eq(schema.selectedSchools.userId, world.owner.id));
    expect((await problem("cloud", world.owner.id))?.message).toContain(
      "No school is selected",
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await runtime.close();
  }
}, 60_000);
