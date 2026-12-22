import { describe, expect, it } from "bun:test";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import {
  createSupportChatClientFromEnv,
  HttpSupportChatClient,
  type SupportChatClient,
  type SupportSessionInput,
} from "./support-chat.js";
import { dispatch } from "./test-learner-auth.js";

class RecordingSupportChatClient implements SupportChatClient {
  sessions: SupportSessionInput[] = [];
  fail = false;

  settings() {
    return {
      enabled: true,
      teamId: "team_1",
      loaderUrl: "https://embed.test/chat.js",
    };
  }

  async createSession(input: SupportSessionInput) {
    if (this.fail) throw new Error("down");
    this.sessions.push(input);
    return { token: "tok_1" };
  }
}

async function setup(supportChat?: SupportChatClient) {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock, supportChat });
  const world = await seedWorld(runtime, clock);
  return { runtime, world };
}

describe.serial("support chat", () => {
  it("is off unless the hosted product has a team configured", () => {
    const env = { FRONTLIT_TEAM_ID: "team_1", FRONTLIT_SUPPORT_API_KEY: "key" };
    expect(createSupportChatClientFromEnv("oss", env).settings().enabled).toBe(false);
    expect(
      createSupportChatClientFromEnv("cloud", { FRONTLIT_TEAM_ID: "team_1" }).settings()
        .enabled,
    ).toBe(false);
    expect(
      createSupportChatClientFromEnv("cloud", {
        ...env,
        FRONTLIT_EMBED_URL: "https://embed.example/",
      }).settings(),
    ).toEqual({
      enabled: true,
      teamId: "team_1",
      loaderUrl: "https://embed.example/chat.js",
    });
  });

  it("sends sessions to FRONTLIT_SERVER, or to the hosted API by default", async () => {
    const urls: string[] = [];
    const request = (async (url: string) => {
      urls.push(url);
      return Response.json({ token: "tok" });
    }) as unknown as typeof fetch;
    const env = { FRONTLIT_TEAM_ID: "team_1", FRONTLIT_SUPPORT_API_KEY: "key" };
    const input: SupportSessionInput = {
      contact: { email: "a@b.test", externalId: "u1" },
      account: { id: "sch_1", name: "School" },
      context: { page: "/" },
    };
    await createSupportChatClientFromEnv(
      "cloud",
      { ...env, FRONTLIT_SERVER: "http://frontlit-api.qa.svc.cluster.local:4000/" },
      request,
    ).createSession(input);
    await createSupportChatClientFromEnv("cloud", env, request).createSession(input);
    expect(urls).toEqual([
      "http://frontlit-api.qa.svc.cluster.local:4000/support-sessions",
      "https://api.frontlit.app/support-sessions",
    ]);
  });

  it("reports the chat as off and refuses sessions when it isn't configured", async () => {
    const { runtime, world } = await setup();
    const headers = {
      cookie: world.owner.sessionCookie,
      "x-school-id": world.schoolA.publicId,
    };
    const settings = await dispatch(runtime, {
      method: "GET",
      path: "/v1/support/chat",
      headers,
    });
    expect(settings.status).toBe(200);
    expect(settings.body).toEqual({ enabled: false, teamId: null, loaderUrl: null });
    const session = await dispatch(runtime, {
      method: "POST",
      path: "/v1/support/sessions",
      headers,
      body: { page: "/media" },
    });
    expect(session.status).toBe(404);
    await runtime.close();
  });

  it("starts a session with the server's view of who is asking", async () => {
    const client = new RecordingSupportChatClient();
    const { runtime, world } = await setup(client);
    const headers = {
      cookie: world.member.sessionCookie,
      "x-school-id": world.schoolA.publicId,
      "user-agent": "TestBrowser/1.0",
    };
    const settings = await dispatch(runtime, {
      method: "GET",
      path: "/v1/support/chat",
      headers,
    });
    expect(settings.body).toMatchObject({ enabled: true, teamId: "team_1" });

    const session = await dispatch(runtime, {
      method: "POST",
      path: "/v1/support/sessions",
      headers,
      body: {
        page: "/media?category=library",
        error: { title: "Error", message: "Unable to load media." },
      },
    });
    expect(session.status).toBe(201);
    expect(session.body).toEqual({ token: "tok_1" });
    expect(client.sessions).toEqual([
      {
        contact: {
          email: "member@example.com",
          name: "Member",
          externalId: world.member.id,
        },
        account: {
          id: world.schoolA.publicId,
          name: expect.any(String),
          url: expect.any(String),
        },
        context: {
          page: "/media?category=library",
          errorTitle: "Error",
          error: "Unable to load media.",
          userAgent: "TestBrowser/1.0",
        },
      },
    ]);

    const invalid = await dispatch(runtime, {
      method: "POST",
      path: "/v1/support/sessions",
      headers,
      body: { page: "x".repeat(2_001) },
    });
    expect(invalid.status).toBe(400);

    client.fail = true;
    const down = await dispatch(runtime, {
      method: "POST",
      path: "/v1/support/sessions",
      headers,
      body: { page: "/media" },
    });
    expect(down.status).toBe(500);
    await runtime.close();
  });

  it("is only for the school's team", async () => {
    const { runtime, world } = await setup(new RecordingSupportChatClient());
    const outsider = await dispatch(runtime, {
      method: "POST",
      path: "/v1/support/sessions",
      headers: {
        cookie: world.outsider.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: { page: "/" },
    });
    expect(outsider.status).toBe(403);
    const anonymous = await dispatch(runtime, {
      method: "GET",
      path: "/v1/support/chat",
      headers: { "x-school-id": world.schoolA.publicId },
    });
    expect(anonymous.status).toBe(401);
    await runtime.close();
  });

  it("sends the session request with the team's key", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const client = new HttpSupportChatClient(
      {
        teamId: "team_1",
        apiKey: "secret",
        apiUrl: "https://api.test",
        embedUrl: "https://embed.test",
      },
      (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return Response.json({ token: "tok_2" });
      }) as unknown as typeof fetch,
    );
    const input: SupportSessionInput = {
      contact: { email: "a@b.test", externalId: "u1" },
      account: { id: "sch_1", name: "School" },
      context: { page: "/" },
    };
    expect(await client.createSession(input)).toEqual({ token: "tok_2" });
    expect(calls[0]!.url).toBe("https://api.test/support-sessions");
    expect(
      (calls[0]!.init.headers as Record<string, string>)["x-frontlit-apikey"],
    ).toBe("secret");
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual(input);
  });
});
