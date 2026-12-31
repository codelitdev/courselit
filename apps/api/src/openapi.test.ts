import { describe, expect, it } from "bun:test";
import {
  contract,
  staffNotificationPreferenceTypeSchema,
} from "@courselit/api-contract";
import { OPERATION_DESCRIPTIONS } from "./mcp-tools/operation-descriptions.js";
import { STAFF_NOTIFICATION_TYPES } from "./notifications.js";
import { createOpenApiDocument } from "./openapi.js";
import { operationTitle, REFERENCE_DESCRIPTIONS } from "./openapi-descriptions/index.js";

describe("CourseLit OpenAPI tags", () => {
  const document = createOpenApiDocument("https://api.example.test");

  it("declares feature groups and assigns representative routes", () => {
    expect(document.paths["/health"]?.get?.tags).toEqual(["System"]);
    expect(document.paths["/v1/products"]?.get?.tags).toEqual(["Products & Courses"]);
    expect(document.paths["/v1/community"]?.get?.tags).toEqual(["Communities"]);
    expect(document.paths["/v1/events"]?.get?.tags).toEqual(["Events"]);
    expect(document.paths["/v1/learner/auth/email-code/verify"]?.post?.tags).toEqual([
      "Learners",
    ]);
    expect(
      document.paths["/v1/public/{schoolId}/checkout-sessions"]?.post?.tags,
    ).toEqual(["Storefront & Payments"]);
    expect(document.paths["/v1/public/{schoolId}/site/pages"]?.get?.tags).toEqual([
      "Public Website",
    ]);
    expect(document.paths["/v1/school/website/pages"]?.get?.tags).toEqual([
      "School Website",
    ]);
  });

  it("exposes editable protocol and host server variables", () => {
    const productionDocument = createOpenApiDocument(
      "https://api.courselit.cluster.clqa.site",
    );
    expect(productionDocument.servers).toEqual([
      {
        url: "{protocol}://{host}",
        description: "API Server",
        variables: {
          protocol: { default: "https", enum: ["https", "http"] },
          host: { default: "api.courselit.cluster.clqa.site" },
        },
      },
    ]);

    const localDocument = createOpenApiDocument("http://127.0.0.1:4000");
    expect(localDocument.servers?.[0]?.variables?.protocol?.default).toBe("http");
    expect(localDocument.servers?.[0]?.variables?.host?.default).toBe("127.0.0.1:4000");
  });

  it("assigns every operation exactly one declared tag", () => {
    const declaredTags = new Set(document.tags?.map(({ name }) => name));
    const httpMethods = new Set([
      "get",
      "put",
      "post",
      "delete",
      "options",
      "head",
      "patch",
      "trace",
    ]);

    for (const pathItem of Object.values(document.paths)) {
      for (const [method, operation] of Object.entries(pathItem ?? {})) {
        if (!httpMethods.has(method)) continue;
        const tags = (operation as { tags?: string[] }).tags;
        expect(tags).toHaveLength(1);
        expect(declaredTags.has(tags?.[0] ?? "")).toBe(true);
      }
    }
  });

  it("generates request and query schemas from the zod contract", () => {
    // @ts-rest/open-api emits `{}` for schemas from an unsupported zod major
    // instead of failing, so check that real schemas come through.
    const createSpace = document.paths["/v1/spaces"]?.post as {
      requestBody?: { content: Record<string, { schema: Record<string, unknown> }> };
    };
    expect(createSpace.requestBody?.content["application/json"]?.schema).toMatchObject({
      type: "object",
      properties: { name: { type: "string", minLength: 1, maxLength: 100 } },
    });

    const listProducts = document.paths["/v1/products"]?.get as {
      parameters?: Array<{ name: string; schema?: Record<string, unknown> }>;
    };
    expect(listProducts.parameters?.length).toBeGreaterThan(0);
    for (const parameter of listProducts.parameters ?? []) {
      expect(parameter.schema).not.toEqual({});
    }
  });

  it("leaves out community operations no caller could use (#1337)", () => {
    expect(document.paths["/v1/communities"]).toBeUndefined();
    expect(document.paths["/v1/communities/{communityId}/reactions"]).toBeUndefined();
    expect(document.paths["/v1/community-posts/{postId}/subscription"]).toBeUndefined();
    const comments = document.paths["/v1/community-posts/{postId}/comments"];
    expect(comments?.get).toBeDefined();
    expect(comments?.post).toBeUndefined();
    const reports = document.paths["/v1/communities/{communityId}/reports"];
    expect(reports?.get).toBeDefined();
    expect(reports?.post).toBeUndefined();
    // Members still comment, react, follow and report from the school's site.
    for (const path of [
      "/v1/learner/community-posts/{postId}/comments",
      "/v1/learner/communities/{communityId}/reactions",
      "/v1/learner/community-posts/{postId}/subscription",
      "/v1/learner/communities/{communityId}/reports",
    ]) {
      expect(document.paths[path]?.post).toBeDefined();
    }
  });
});

describe("CourseLit OpenAPI operation ids", () => {
  const document = createOpenApiDocument("https://api.example.test");
  type Operation = { operationId?: string; summary?: string; description?: string };
  const operations = Object.values(document.paths).flatMap((item) =>
    ["get", "post", "put", "patch", "delete"].flatMap((method) => {
      const operation = (item as Record<string, Operation | undefined>)[method];
      return operation ? [operation] : [];
    }),
  );

  it("names every operation after its contract key, once", () => {
    const ids = operations.map((operation) => operation.operationId);
    expect(ids.every((id) => typeof id === "string" && id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(ids)).toEqual(new Set(Object.keys(contract)));
  });

  it("gives every operation a title and a description", () => {
    const missing = operations.filter(
      ({ summary, description }) => !summary?.trim() || !description?.trim(),
    );
    // A new operation needs an entry in OPERATION_DESCRIPTIONS when it is an AI
    // tool, or else in openapi-descriptions.
    expect(missing.map(({ operationId }) => operationId)).toEqual([]);
  });

  it("speaks to API clients, not to AI assistants", () => {
    const tools = /`?\b(?:apply_course_outline|(?:list|get|create|update|delete|publish)_[a-z_]+)\b/;
    const spoken = operations.filter(
      ({ description = "" }) =>
        tools.test(description) ||
        /confirm with the user|ask (?:them|the user)|connected user/i.test(description),
    );
    expect(spoken.map(({ operationId }) => operationId)).toEqual([]);
    const deleted = operations.find(({ operationId }) => operationId === "deleteEvent");
    expect(deleted?.description).toContain("`POST /v1/events/{eventId}/cancel`");
  });

  it("points only to endpoints that exist", () => {
    const paths = document.paths as Record<string, Record<string, unknown> | undefined>;
    for (const { operationId, description = "" } of operations) {
      for (const [, method, path] of description.matchAll(/`([A-Z]+) (\/[^`]*)`/g)) {
        expect({ operationId, path, exists: Boolean(paths[path!]?.[method!.toLowerCase()]) }).toEqual({
          operationId,
          path: path!,
          exists: true,
        });
      }
    }
  });

  it("writes text only for operations that exist and have none", () => {
    for (const operationId of Object.keys(REFERENCE_DESCRIPTIONS)) {
      expect(Object.keys(contract)).toContain(operationId);
      expect(Object.keys(OPERATION_DESCRIPTIONS)).not.toContain(operationId);
    }
  });

  it("never names the services behind CourseLit", () => {
    for (const { summary, description } of operations) {
      expect(`${summary} ${description}`).not.toMatch(/sendlit|frontlit|medialit/i);
    }
  });

  it("makes titles from operation ids", () => {
    expect(operationTitle("listEventRsvps")).toBe("List event RSVPs");
    expect(operationTitle("processScormPackage")).toBe("Process SCORM package");
    expect(operationTitle("learnerMe")).toBe("Get the signed-in learner");
  });
});

describe("documented responses", () => {
  it("lists every notification type staff preferences can return", () => {
    expect([...staffNotificationPreferenceTypeSchema.options].sort()).toEqual(
      [...STAFF_NOTIFICATION_TYPES].sort(),
    );
    const items = STAFF_NOTIFICATION_TYPES.map((type) => ({
      type,
      appEnabled: true,
      emailEnabled: false,
    }));
    const { responses } = contract.listStaffNotificationPreferences;
    expect(responses[200].safeParse({ items }).success).toBe(true);
    expect(
      contract.updateStaffNotificationPreference.responses[200].safeParse(items.at(-1))
        .success,
    ).toBe(true);
  });

  it("does not promise a total for email templates", () => {
    for (const operation of [
      contract.listMailTemplates,
      contract.listSystemMailTemplates,
    ]) {
      expect(operation.responses[200].safeParse({ items: [] }).success).toBe(true);
    }
  });

  it("documents the conflict for a product address already in use", () => {
    const document = createOpenApiDocument("https://api.example.test");
    expect(document.paths["/v1/products"]?.post?.responses).toHaveProperty("409");
    expect(document.paths["/v1/products/{productId}"]?.patch?.responses).toHaveProperty(
      "409",
    );
  });
});
