import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import { dispatch } from "./dispatch.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { listSchoolsForUser, resolveSchoolByHost, storefrontOriginForHost } from "./schools.js";
import { seedWorld } from "./seed.js";
import {
  createSchoolCustomHost,
  customDomainConfig,
  type DnsResolver,
  HOST_FAILURES_BEFORE_NOTICE,
  HOST_FAILURES_BEFORE_UNVERIFIED,
  recheckCustomDomains,
  verifySchoolCustomHost,
} from "./school-hosts.js";

type DnsRecords = {
  txt: Record<string, string[][]>;
  cname: Record<string, string[]>;
  a: Record<string, string[]>;
};

function stubDns(runtime: Awaited<ReturnType<typeof createPgliteRuntime>>) {
  const records: DnsRecords = { txt: {}, cname: {}, a: {} };
  const missing = () => Promise.reject(Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }));
  const resolver: DnsResolver = {
    resolveTxt: (hostname) => (records.txt[hostname] ? Promise.resolve(records.txt[hostname]) : missing()),
    resolveCname: (hostname) =>
      records.cname[hostname] ? Promise.resolve(records.cname[hostname]) : missing(),
    resolve4: (hostname) => (records.a[hostname] ? Promise.resolve(records.a[hostname]) : missing()),
  };
  runtime.dnsResolver = resolver;
  return records;
}

describe("storefront origin", () => {
  it("uses http for localhost, https elsewhere, and the configured local port", () => {
    const originalPort = process.env.STOREFRONT_PORT;
    try {
      delete process.env.STOREFRONT_PORT;
      expect(storefrontOriginForHost("hathi.localhost")).toBe("http://hathi.localhost");
      expect(storefrontOriginForHost("learn.example.net")).toBe("https://learn.example.net");
      expect(storefrontOriginForHost(null)).toBeNull();
      process.env.STOREFRONT_PORT = "3002";
      expect(storefrontOriginForHost("hathi.localhost")).toBe("http://hathi.localhost:3002");
    } finally {
      if (originalPort === undefined) delete process.env.STOREFRONT_PORT;
      else process.env.STOREFRONT_PORT = originalPort;
    }
  });
});

describe.serial("school custom host lifecycle", () => {
  it("returns runtime storefront hosts and prefers a verified custom host", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalPlatformDomain = process.env.PLATFORM_SITE_DOMAIN;
    const originalPort = process.env.STOREFRONT_PORT;
    process.env.NODE_ENV = "test";
    delete process.env.STOREFRONT_PORT;
    process.env.PLATFORM_SITE_DOMAIN = "schools.example.test";

    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      const initialSchools = await listSchoolsForUser(runtime.db, world.owner.id);
      expect(
        initialSchools.find((school) => school.id === world.schoolA.publicId)?.storefrontHost,
      ).toBe("school-a.schools.example.test");

      const [schoolRow] = await runtime.db
        .select({ id: schema.schools.id })
        .from(schema.schools)
        .where(eq(schema.schools.id, world.schoolA.id))
        .limit(1);
      const now = clock.now();
      await runtime.db.insert(schema.schoolHosts).values({
        id: crypto.randomUUID(),
        schoolId: schoolRow!.id,
        hostname: "learn.school-a.example.net",
        kind: "custom",
        verificationStatus: "verified",
        verificationToken: null,
        verifiedAt: now,
        isPrimary: false,
        createdAt: now,
        updatedAt: now,
      });

      const updatedSchools = await listSchoolsForUser(runtime.db, world.owner.id);
      expect(
        updatedSchools.find((school) => school.id === world.schoolA.publicId)?.storefrontHost,
      ).toBe("learn.school-a.example.net");
      expect(
        updatedSchools.find((school) => school.id === world.schoolA.publicId)?.storefrontOrigin,
      ).toBe("https://learn.school-a.example.net");
    } finally {
      await runtime.close();
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
      if (originalPlatformDomain === undefined) delete process.env.PLATFORM_SITE_DOMAIN;
      else process.env.PLATFORM_SITE_DOMAIN = originalPlatformDomain;
      if (originalPort !== undefined) process.env.STOREFRONT_PORT = originalPort;
    }
  });

  it("redirects the default subdomain only while the custom domain is verified", async () => {
    const originalPort = process.env.STOREFRONT_PORT;
    delete process.env.STOREFRONT_PORT;
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      const admin = (method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown) =>
        dispatch(runtime, {
          method,
          path,
          headers: {
            cookie: world.owner.sessionCookie,
            "x-school-id": world.schoolA.publicId,
          },
          body,
        });
      const setRedirect = (redirectDefaultDomain: boolean) =>
        admin("PATCH", `/v1/schools/${world.schoolA.publicId}`, { redirectDefaultDomain });
      const hostState = async (host: string) =>
        (
          (
            await dispatch(runtime, {
              method: "GET",
              path: `/v1/public/resolve-host?host=${encodeURIComponent(host)}`,
              headers: {},
            })
          ).body as { canonicalOrigin: string | null; redirect: boolean }
        );
      const setStatus = (verificationStatus: "verified" | "unverified") =>
        runtime.db
          .update(schema.schoolHosts)
          .set({ verificationStatus })
          .where(eq(schema.schoolHosts.hostname, "learn.example.com"));
      const subdomain = "school-a.courselit.app";
      const main = { canonicalOrigin: null, redirect: false };
      const second = { canonicalOrigin: "https://learn.example.com", redirect: false };

      // It can't be turned on without somewhere to send visitors.
      await admin("POST", "/v1/school/hosts", { hostname: "learn.example.com" });
      const early = await setRedirect(true);
      expect(early.status).toBe(409);
      expect(JSON.stringify(early.body)).toContain("verified_custom_domain_required");

      // A new domain redirects as soon as it is verified, and not before.
      expect(await hostState(subdomain)).toMatchObject(main);
      await setStatus("verified");
      expect(await hostState(subdomain)).toMatchObject({ ...second, redirect: true });
      expect((await setRedirect(false)).status).toBe(200);
      expect(await hostState(subdomain)).toMatchObject(second);
      // Adding the same domain again keeps the school's choice.
      await admin("POST", "/v1/school/hosts", { hostname: "learn.example.com" });
      expect(await hostState(subdomain)).toMatchObject(second);
      expect((await setRedirect(true)).body).toMatchObject({ redirectDefaultDomain: true });
      expect(await hostState(subdomain)).toMatchObject({ ...second, redirect: true });
      // The custom domain never redirects to itself, however it is written.
      expect(await hostState("LEARN.example.com.:443")).toMatchObject(main);
      expect(await hostState("school-b.courselit.app")).toMatchObject(main);

      // A domain that lost its DNS records must not take the site down.
      await setStatus("unverified");
      expect(await hostState(subdomain)).toMatchObject(main);
      await setStatus("verified");

      expect((await setRedirect(false)).status).toBe(200);
      expect(await hostState(subdomain)).toMatchObject(second);

      // Removing the domain turns it off, with nowhere left to redirect to.
      await setRedirect(true);
      await admin("DELETE", "/v1/school/hosts/learn.example.com");
      expect(await hostState(subdomain)).toMatchObject(main);
      const [school] = await runtime.db
        .select({ redirect: schema.schools.redirectDefaultDomain })
        .from(schema.schools)
        .where(eq(schema.schools.id, world.schoolA.id));
      expect(school!.redirect).toBe(false);
    } finally {
      await runtime.close();
      if (originalPort !== undefined) process.env.STOREFRONT_PORT = originalPort;
    }
  });

  it("adds, verifies, resolves, removes, and reuses a custom host", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const dns = stubDns(runtime);

    const created = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/hosts",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: { hostname: "HTTPS://learn.example.com." },
    });
    expect(created.status).toBe(201);
    const createdBody = created.body as {
      host: { hostname: string; verificationStatus: string };
      verification: { name: string; value: string };
    };
    expect(createdBody.host).toMatchObject({
      hostname: "learn.example.com",
      verificationStatus: "unverified",
    });
    expect(createdBody.verification.name).toBe(
      "_courselit-verification.learn.example.com",
    );
    expect(createdBody.verification.value).toMatch(/^[0-9a-f]{32}$/);
    const token = createdBody.verification.value;

    const listed = await dispatch(runtime, {
      method: "GET",
      path: "/v1/school/hosts",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(listed.status).toBe(200);
    expect(listed.body).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({
          hostname: "learn.example.com",
          verificationRecords: {
            cnameTarget: customDomainConfig().cnameTarget,
            txtName: "_courselit-verification.learn.example.com",
            txtValue: token,
            kind: "cname",
            txtSatisfied: null,
            routingSatisfied: null,
          },
        }),
      ]),
    });

    expect(await resolveSchoolByHost(runtime.db, "learn.example.com")).toBeNull();
    // Without DNS records the check fails and records which side is missing.
    const unconfigured = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/hosts/learn.example.com/verify",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: {},
    });
    expect(unconfigured.body).toMatchObject({
      verificationStatus: "unverified",
      verificationRecords: { txtSatisfied: false, routingSatisfied: false },
    });
    expect(await resolveSchoolByHost(runtime.db, "learn.example.com")).toBeNull();

    dns.txt["_courselit-verification.learn.example.com"] = [[token]];
    const txtOnly = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/hosts/learn.example.com/verify",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: {},
    });
    expect(txtOnly.body).toMatchObject({
      verificationStatus: "unverified",
      verificationRecords: { txtSatisfied: true, routingSatisfied: false },
    });

    // A CNAME chain that reaches the target satisfies routing.
    dns.cname["learn.example.com"] = ["edge.example.net."];
    dns.cname["edge.example.net"] = [`${customDomainConfig().cnameTarget.toUpperCase()}.`];
    const checkedDns = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/hosts/learn.example.com/verify",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: {},
    });
    expect(checkedDns.status).toBe(200);
    expect(checkedDns.body).toMatchObject({
      hostname: "learn.example.com",
      verificationStatus: "verified",
    });

    const verified = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/hosts/learn.example.com/verify",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: {},
    });
    expect(verified.status).toBe(200);
    expect(verified.body).toMatchObject({
      hostname: "learn.example.com",
      verificationStatus: "verified",
    });
    expect((await resolveSchoolByHost(runtime.db, "learn.example.com"))?.id).toBe(
      world.schoolA.id,
    );

    const removed = await dispatch(runtime, {
      method: "DELETE",
      path: "/v1/school/hosts/learn.example.com",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(removed.status).toBe(204);
    expect(await resolveSchoolByHost(runtime.db, "learn.example.com")).toBeNull();

    const reused = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/hosts",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: { hostname: "learn.example.com" },
    });
    expect(reused.status).toBe(201);
    const audit = await runtime.db
      .select({ action: schema.auditEvents.action })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.schoolId, world.schoolA.id));
    expect(audit.map((event) => event.action)).toEqual(
      expect.arrayContaining([
        "school.host_added",
        "school.host_verified",
        "school.host_removed",
      ]),
    );
    await runtime.close();
  });

  it("verifies apex domains through their A records", async () => {
    const originalARecords = process.env.CUSTOM_DOMAIN_A_RECORDS;
    process.env.CUSTOM_DOMAIN_A_RECORDS = "203.0.113.10, 203.0.113.11";
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    try {
      const world = await seedWorld(runtime, clock);
      const dns = stubDns(runtime);
      const headers = {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      };
      const created = await dispatch(runtime, {
        method: "POST",
        path: "/v1/school/hosts",
        headers,
        body: { hostname: "example.org" },
      });
      expect(created.status).toBe(201);
      const token = (created.body as { verification: { value: string } }).verification
        .value;
      dns.txt["_courselit-verification.example.org"] = [[token.slice(0, 10), token.slice(10)]];

      dns.a["example.org"] = ["203.0.113.10"];
      const partial = await dispatch(runtime, {
        method: "POST",
        path: "/v1/school/hosts/example.org/verify",
        headers,
        body: {},
      });
      expect(partial.body).toMatchObject({
        verificationStatus: "unverified",
        verificationRecords: { kind: "alias", txtSatisfied: true, routingSatisfied: false },
      });

      dns.a["example.org"] = ["203.0.113.11", "203.0.113.10"];
      const verified = await dispatch(runtime, {
        method: "POST",
        path: "/v1/school/hosts/example.org/verify",
        headers,
        body: {},
      });
      expect(verified.body).toMatchObject({
        verificationStatus: "verified",
        verificationRecords: { txtSatisfied: true, routingSatisfied: true },
      });

      // Removing the TXT record and re-checking stops serving the domain.
      delete dns.txt["_courselit-verification.example.org"];
      const rechecked = await dispatch(runtime, {
        method: "POST",
        path: "/v1/school/hosts/example.org/verify",
        headers,
        body: {},
      });
      expect(rechecked.body).toMatchObject({ verificationStatus: "unverified" });
      expect(await resolveSchoolByHost(runtime.db, "example.org")).toBeNull();
    } finally {
      await runtime.close();
      if (originalARecords === undefined) delete process.env.CUSTOM_DOMAIN_A_RECORDS;
      else process.env.CUSTOM_DOMAIN_A_RECORDS = originalARecords;
    }
  });

  it("enforces admin scope, tenant uniqueness, and primary-host protection", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);

    const member = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/hosts",
      headers: {
        cookie: world.member.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: { hostname: "courses.example.com" },
    });
    expect(member.status).toBe(403);

    const created = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/hosts",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
      body: { hostname: "courses.example.com" },
    });
    expect(created.status).toBe(201);
    // A claim nobody proved doesn't keep the domain from another school.
    const claim = await dispatch(runtime, {
      method: "POST",
      path: "/v1/school/hosts",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolB.publicId,
      },
      body: { hostname: "COURSES.EXAMPLE.COM" },
    });
    expect(claim.status).toBe(201);

    const primary = await dispatch(runtime, {
      method: "DELETE",
      path: "/v1/school/hosts/school-a",
      headers: {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      },
    });
    expect(primary.status).toBe(409);
    expect(primary.body).toMatchObject({
      code: "conflict",
      details: { reason: "primary_host_cannot_be_removed" },
    });
    expect(await resolveSchoolByHost(runtime.db, "not-a-real-school")).toBeNull();
    await runtime.close();
  });
});

describe.serial("addresses that can't be a custom domain", () => {
  it("refuses IP addresses and the platform's own hosts", async () => {
    const clock = { now: () => new Date("2026-03-01T00:00:00.000Z") };
    const runtime = await createPgliteRuntime({ clock });
    const before = {
      PLATFORM_SITE_DOMAIN: process.env.PLATFORM_SITE_DOMAIN,
      WEB_ORIGIN: process.env.WEB_ORIGIN,
    };
    process.env.PLATFORM_SITE_DOMAIN = "schools.test";
    process.env.WEB_ORIGIN = "https://admin.platform.test";
    try {
      const world = await seedWorld(runtime, clock);
      const add = (hostname: string) =>
        createSchoolCustomHost(
          runtime.db,
          {
            schoolId: world.schoolA.id,
            actorId: world.owner.id,
            hostname,
            requestId: "req",
          },
          clock,
        );
      for (const ip of ["1.2.3.4", "0x7f.1"]) {
        expect((await add(ip)).ok).toBe(false);
      }
      for (const hostname of ["app.schools.test", "admin.platform.test"]) {
        const refused = await add(hostname);
        expect(refused).toMatchObject({
          ok: false,
          error: { safeDetails: { reason: "platform_domain" } },
        });
      }
      expect((await add("learn4.example.com")).ok).toBe(true);
    } finally {
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await runtime.close();
    }
  });
});

describe.serial("custom domain ownership", () => {
  const HOST = "learn.example.com";
  const PLATFORM_IP = "192.0.2.10";
  const WEEK = 7 * 24 * 60 * 60 * 1000;

  async function setup() {
    let at = new Date("2026-03-01T00:00:00.000Z").getTime();
    const clock = { now: () => new Date(at) };
    const runtime = await createPgliteRuntime({ clock });
    const world = await seedWorld(runtime, clock);
    const dns = stubDns(runtime);
    const config = customDomainConfig();
    dns.a[config.cnameTarget] = [PLATFORM_IP];
    const input = (schoolId: string) => ({
      schoolId,
      actorId: world.owner.id,
      hostname: HOST,
      requestId: "req",
    });
    const add = async (schoolId: string) => {
      const created = await createSchoolCustomHost(runtime.db, input(schoolId), clock);
      if (!created.ok) throw new Error("host_not_added");
      return created.value.verification.value;
    };
    const verify = (schoolId: string) =>
      verifySchoolCustomHost(runtime.db, input(schoolId), clock, {
        resolver: runtime.dnsResolver,
      });
    const connect = async (schoolId: string) => {
      const token = await add(schoolId);
      dns.txt[`_courselit-verification.${HOST}`] = [[token]];
      dns.cname[HOST] = [config.cnameTarget];
      const verified = await verify(schoolId);
      if (!verified.ok || verified.value.verificationStatus !== "verified") {
        throw new Error("host_not_verified");
      }
    };
    const recheck = () =>
      recheckCustomDomains(runtime.db, clock, { resolver: runtime.dnsResolver });
    const nextWeek = () => {
      at += WEEK;
    };
    const hostEmails = async () =>
      (await runtime.db.select().from(schema.integrationOutboxJobs)).filter((job) =>
        JSON.stringify(job.payload).includes("custom-domain-"),
      ).length;
    const servedBy = async () => (await resolveSchoolByHost(runtime.db, HOST))?.id ?? null;
    return { runtime, world, dns, config, add, verify, connect, recheck, nextWeek, hostEmails, servedBy };
  }

  it("gives the domain to the school whose DNS records are in place", async () => {
    const t = await setup();
    await t.add(t.world.schoolB.id);
    await t.connect(t.world.schoolA.id);
    expect(await t.servedBy()).toBe(t.world.schoolA.id);

    // The other claim can't replace a verified one, even with its own record.
    const [other] = (await t.runtime.db.select().from(schema.schoolHosts)).filter(
      (row) => row.hostname === HOST && row.schoolId === t.world.schoolB.id,
    );
    t.dns.txt[`_courselit-verification.${HOST}`]!.push([other!.verificationToken!]);
    expect(await t.verify(t.world.schoolB.id)).toMatchObject({
      ok: false,
      error: { safeDetails: { reason: "hostname_taken" } },
    });

    // A deleted school gives the domain up.
    await t.runtime.db
      .update(schema.schools)
      .set({ status: "deleted" })
      .where(eq(schema.schools.id, t.world.schoolA.id));
    expect(await t.verify(t.world.schoolB.id)).toMatchObject({ ok: true });
    expect(await t.servedBy()).toBe(t.world.schoolB.id);
    await t.runtime.close();
  });

  it("stops following an endless CNAME chain", async () => {
    const t = await setup();
    const token = await t.add(t.world.schoolA.id);
    t.dns.txt[`_courselit-verification.${HOST}`] = [[token]];
    let lookups = 0;
    const resolver: DnsResolver = {
      ...t.runtime.dnsResolver!,
      resolveCname: async () => [`hop-${++lookups}.example.com`],
    };
    const result = await verifySchoolCustomHost(
      t.runtime.db,
      { schoolId: t.world.schoolA.id, actorId: "u", hostname: HOST, requestId: "req" },
      { now: () => new Date() },
      { resolver },
    );
    expect(result).toMatchObject({ ok: true, value: { verificationStatus: "unverified" } });
    expect(lookups).toBeLessThan(20);
    await t.runtime.close();
  });

  it("keeps a domain without its TXT record while it still points here", async () => {
    const t = await setup();
    await t.connect(t.world.schoolA.id);
    delete t.dns.txt[`_courselit-verification.${HOST}`];
    for (let week = 0; week < HOST_FAILURES_BEFORE_UNVERIFIED + 2; week += 1) {
      t.nextWeek();
      expect(await t.recheck()).toEqual({ checked: 1, notified: 0, unverified: 0 });
    }
    // Pointing here with an A record counts too.
    delete t.dns.cname[HOST];
    t.dns.a[HOST] = [PLATFORM_IP];
    t.nextWeek();
    await t.recheck();
    expect(await t.servedBy()).toBe(t.world.schoolA.id);
    expect(await t.hostEmails()).toBe(0);
    await t.runtime.close();
  });

  it("changes nothing while DNS can't be reached from this server", async () => {
    const t = await setup();
    await t.connect(t.world.schoolA.id);
    t.dns.txt = {};
    t.dns.cname = {};
    t.dns.a = {};
    for (let week = 0; week < HOST_FAILURES_BEFORE_UNVERIFIED + 2; week += 1) {
      t.nextWeek();
      expect((await t.recheck()).unverified).toBe(0);
    }
    expect(await t.servedBy()).toBe(t.world.schoolA.id);
    await t.runtime.close();
  });

  it("warns the owner first and disconnects a domain that moved away weeks later", async () => {
    const t = await setup();
    await t.connect(t.world.schoolA.id);
    const cname = t.dns.cname[HOST]!;
    delete t.dns.txt[`_courselit-verification.${HOST}`];
    delete t.dns.cname[HOST];

    // A single failure is forgotten once the records are back.
    t.nextWeek();
    expect(await t.recheck()).toEqual({ checked: 1, notified: 0, unverified: 0 });
    // Running again the same week doesn't count twice.
    expect((await t.recheck()).checked).toBe(0);
    t.dns.cname[HOST] = cname;
    t.nextWeek();
    await t.recheck();
    delete t.dns.cname[HOST];

    for (let failure = 1; failure <= HOST_FAILURES_BEFORE_UNVERIFIED; failure += 1) {
      expect(await t.servedBy()).toBe(t.world.schoolA.id);
      t.nextWeek();
      const result = await t.recheck();
      expect(result.notified).toBe(failure === HOST_FAILURES_BEFORE_NOTICE ? 1 : 0);
      expect(result.unverified).toBe(failure === HOST_FAILURES_BEFORE_UNVERIFIED ? 1 : 0);
    }
    expect(await t.servedBy()).toBeNull();
    expect(await t.hostEmails()).toBe(2);
    await t.runtime.close();
  });
});
