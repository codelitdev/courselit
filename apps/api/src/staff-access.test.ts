import { describe, expect, it } from "bun:test";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { disconnectAiConnection } from "./onboarding.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";

async function setup() {
  const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
  const runtime = await createPgliteRuntime({ clock });
  const world = await seedWorld(runtime, clock);
  const accountOf = async (userId: string) =>
    (
      await runtime.db
        .select()
        .from(schema.schoolAccounts)
        .where(
          and(
            eq(schema.schoolAccounts.schoolId, world.schoolA.id),
            eq(schema.schoolAccounts.userId, userId),
          ),
        )
    )[0]!;
  const setPermissions = async (userId: string, permissions: string[]) => {
    const account = await accountOf(userId);
    await runtime.db
      .update(schema.memberships)
      .set({ permissions })
      .where(eq(schema.memberships.schoolAccountId, account.id));
  };
  const call = (cookie: string, method: string, path: string, body?: unknown) =>
    dispatch(runtime, {
      method,
      path,
      headers: { cookie, "x-school-id": world.schoolA.publicId },
      ...(body === undefined ? {} : { body }),
    });
  return { runtime, world, clock, accountOf, setPermissions, call };
}

describe.serial("connected apps", () => {
  it("stop working as soon as they are disconnected", async () => {
    const { runtime, world } = await setup();
    const headers = {
      authorization: `Bearer ${world.owner.oauthToken}`,
      "x-school-id": world.schoolA.publicId,
    };
    const rest = () => dispatch(runtime, { method: "GET", path: "/v1/products", headers });
    const mcp = () =>
      dispatch(runtime, {
        method: "POST",
        path: "/mcp",
        headers,
        body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      });
    expect((await rest()).status).toBe(200);
    expect((await mcp()).status).toBe(200);

    const [consent] = await runtime.db
      .select({ clientId: schema.oauthConsent.clientId })
      .from(schema.oauthConsent)
      .where(eq(schema.oauthConsent.userId, world.owner.id));
    expect((await disconnectAiConnection(runtime.db, world.owner.id, consent!.clientId)).ok).toBe(true);
    expect((await rest()).status).toBe(401);
    expect((await mcp()).status).toBe(401);
    await runtime.close();
  });
});

describe.serial("contacts who are on the team", () => {
  it("can only be deactivated or deleted by someone who manages the team", async () => {
    const { runtime, world, accountOf, setPermissions, call } = await setup();
    const owner = await accountOf(world.owner.id);
    const member = await accountOf(world.member.id);
    const staff = world.member.sessionCookie;
    await setPermissions(world.member.id, ["contacts:read", "contacts:write", "contacts:delete", "members:manage"]);
    const reasonOf = (response: { body: unknown }) =>
      (response.body as { details?: { reason?: string } }).details?.reason;

    const deactivateOwner = await call(staff, "PATCH", `/v1/contacts/${owner.publicId}`, {
      status: "deactivated",
    });
    expect(deactivateOwner.status).toBe(403);
    expect(reasonOf(deactivateOwner)).toBe("cannot_deactivate_school_owner");
    const deactivateSelf = await call(staff, "PATCH", `/v1/contacts/${member.publicId}`, {
      status: "deactivated",
    });
    expect(deactivateSelf.status).toBe(403);

    // Editing a profile stays possible, also when the form sends the status along.
    const rename = await call(staff, "PATCH", `/v1/contacts/${owner.publicId}`, {
      name: "The Owner",
      status: "active",
    });
    expect(rename.status).toBe(200);

    // The owner manages the team.
    const byOwner = await call(
      world.owner.sessionCookie,
      "PATCH",
      `/v1/contacts/${member.publicId}`,
      { status: "deactivated" },
    );
    expect(byOwner.status).toBe(200);
    await runtime.close();
  });

  it("are refused to staff without the team permission", async () => {
    const { runtime, world, accountOf, setPermissions, call } = await setup();
    await setPermissions(world.member.id, ["contacts:read", "contacts:write", "contacts:delete"]);
    const member = await accountOf(world.member.id);
    // A second team member with no special rights.
    const { userId } = (
      await runtime.db
        .insert(schema.schoolAccounts)
        .values({
          ...member,
          id: crypto.randomUUID(),
          publicId: "cnt_colleague",
          userId: world.outsider.id,
          email: world.outsider.email,
        })
        .returning()
    )[0]!;
    const colleague = await accountOf(userId!);
    const [membership] = await runtime.db
      .select()
      .from(schema.memberships)
      .where(eq(schema.memberships.schoolAccountId, member.id));
    await runtime.db.insert(schema.memberships).values({
      ...membership!,
      id: crypto.randomUUID(),
      publicId: "mem_colleague",
      schoolAccountId: colleague.id,
      permissions: ["products:read"],
    });
    for (const [method, body] of [
      ["PATCH", { status: "deactivated" }],
      ["DELETE", undefined],
    ] as const) {
      const refused = await call(
        world.member.sessionCookie,
        method,
        `/v1/contacts/${colleague.publicId}`,
        body,
      );
      expect([method, refused.status, refused.body]).toMatchObject([
        method,
        403,
        { details: { reason: "contact_is_team_member" } },
      ]);
    }
    await runtime.close();
  });
});

describe.serial("invitations whose sender is gone", () => {
  it("can't be accepted until another team member resends them", async () => {
    const { runtime, world, call } = await setup();
    const created = await call(world.owner.sessionCookie, "POST", "/v1/school/team/invitations", {
      email: world.outsider.email,
      permissions: ["products:read"],
    });
    expect(created.status).toBe(201);
    const invitation = created.body as { id: string; token: string };
    await runtime.db.update(schema.invitations).set({ invitedBySchoolAccountId: null });
    const accept = (token: string) =>
      call(
        world.outsider.sessionCookie,
        "POST",
        "/v1/team-invitations/accept",
        { invitationId: invitation.id, token },
      );
    const refused = await accept(invitation.token);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ details: { reason: "inviter_ineligible" } });

    const resent = await call(
      world.owner.sessionCookie,
      "POST",
      `/v1/school/team/invitations/${invitation.id}/resend`,
    );
    expect(resent.status).toBe(200);
    expect((await accept((resent.body as { token: string }).token)).status).toBe(200);
    await runtime.close();
  });
});
