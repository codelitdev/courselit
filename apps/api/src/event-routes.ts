import {
  createPlatformError,
  type PlatformError,
  type PlatformRequestContext,
  toPublicHttpError,
} from "@codelitdev/platform";
import {
  createEventBodySchema,
  learnerEventListQuerySchema,
  listEventRsvpsQuerySchema,
  listEventsQuerySchema,
  publicEventListQuerySchema,
  setEventRsvpBodySchema,
  updateEventBodySchema,
} from "@courselit/api-contract";
import type { DispatchDeps } from "./deps.js";
import {
  cancelEvent,
  createEvent,
  deleteEvent,
  type EventViewer,
  getAdminEvent,
  getViewerEvent,
  getViewerEventCalendar,
  listAdminEvents,
  listEventRsvps,
  listViewerEvents,
  publishEvent,
  setEventRsvp,
  updateEvent,
} from "./events.js";
import type { CourseLitPermission } from "./permissions.js";
import type { DispatchResponse, IncomingRequest } from "./types.js";

type AdminContext = PlatformRequestContext<string, string, CourseLitPermission>;
type Outcome<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

function respond<T>(result: Outcome<T>, status = 200): DispatchResponse {
  if (!result.ok) {
    const mapped = toPublicHttpError(result.error);
    return { status: mapped.status, body: mapped.body };
  }
  return { status, body: result.value };
}

function badRequest(): DispatchResponse {
  const mapped = toPublicHttpError(createPlatformError("validation_failed"));
  return { status: mapped.status, body: mapped.body };
}

function queryObject(query: URLSearchParams, keys: readonly string[]) {
  return Object.fromEntries(keys.map((key) => [key, query.get(key) ?? undefined]));
}

/**
 * The team's event operations (`/v1/events...`). Credential kind and the
 * policy's permissions are checked before this runs; the event's audience
 * decides the rest (events.ts). Returns null for any other request.
 */
export async function handleAdminEventRequest(
  deps: DispatchDeps,
  request: IncomingRequest,
  path: string,
  query: URLSearchParams,
  context: AdminContext,
  schoolId: string,
): Promise<DispatchResponse | null> {
  if (path === "/v1/events") {
    if (request.method === "GET") {
      const parsed = listEventsQuerySchema.safeParse(
        queryObject(query, ["status", "when", "productId", "cursor", "limit"]),
      );
      if (!parsed.success) return badRequest();
      return respond(
        await listAdminEvents(deps.db, context, schoolId, parsed.data, deps.clock),
      );
    }
    if (request.method === "POST") {
      const parsed = createEventBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) return badRequest();
      return respond(
        await createEvent(deps.db, context, schoolId, parsed.data, deps.clock),
        201,
      );
    }
    return null;
  }
  const match = /^\/v1\/events\/([^/]+)(\/[a-z]+)?$/.exec(path);
  if (!match) return null;
  const eventId = decodeURIComponent(match[1]!);
  const action = match[2] ?? "";
  if (action === "") {
    if (request.method === "GET") {
      return respond(await getAdminEvent(deps.db, context, schoolId, eventId));
    }
    if (request.method === "PATCH") {
      const parsed = updateEventBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) return badRequest();
      return respond(
        await updateEvent(deps.db, context, schoolId, eventId, parsed.data, deps.clock),
      );
    }
    if (request.method === "DELETE") {
      return respond(
        await deleteEvent(deps.db, context, schoolId, eventId, deps.clock),
      );
    }
    return null;
  }
  if (action === "/publish" && request.method === "POST") {
    return respond(await publishEvent(deps.db, context, schoolId, eventId, deps.clock));
  }
  if (action === "/cancel" && request.method === "POST") {
    return respond(await cancelEvent(deps.db, context, schoolId, eventId, deps.clock));
  }
  if (action === "/rsvps" && request.method === "GET") {
    const parsed = listEventRsvpsQuerySchema.safeParse(
      queryObject(query, ["response", "cursor", "limit"]),
    );
    if (!parsed.success) return badRequest();
    return respond(
      await listEventRsvps(deps.db, context, schoolId, eventId, parsed.data),
    );
  }
  return null;
}

/**
 * A signed-in learner's events (`/v1/learner/events...`): those they may
 * attend, their RSVP, and calendar files. Returns null for any other request.
 */
export async function handleLearnerEventRequest(
  deps: DispatchDeps,
  request: IncomingRequest,
  path: string,
  query: URLSearchParams,
  viewer: EventViewer & { schoolAccountId: string },
): Promise<DispatchResponse | null> {
  if (path === "/v1/learner/events" && request.method === "GET") {
    const parsed = learnerEventListQuerySchema.safeParse(
      queryObject(query, ["when", "audience", "productId", "cursor", "limit"]),
    );
    if (!parsed.success) return badRequest();
    return respond(
      await listViewerEvents(deps.db, viewer, parsed.data, deps.clock, "learner"),
    );
  }
  const match = /^\/v1\/learner\/events\/([^/]+)(\/[a-z]+)?$/.exec(path);
  if (!match) return null;
  const eventId = decodeURIComponent(match[1]!);
  const action = match[2] ?? "";
  if (action === "" && request.method === "GET") {
    return respond(
      await getViewerEvent(deps.db, viewer, eventId, deps.clock, "learner"),
    );
  }
  if (action === "/rsvp" && request.method === "PUT") {
    const parsed = setEventRsvpBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) return badRequest();
    return respond(
      await setEventRsvp(deps.db, viewer, eventId, parsed.data.response, deps.clock),
    );
  }
  if (action === "/calendar" && request.method === "GET") {
    return respond(
      await getViewerEventCalendar(deps.db, viewer, eventId, deps.clock, "learner"),
    );
  }
  return null;
}

/**
 * The school site's public events (`/v1/public/:schoolId/events...`), given
 * the route after the school. Only public events show; a learner session of
 * the same school adds their own RSVP. Returns null for any other request.
 */
export async function handlePublicEventRequest(
  deps: DispatchDeps,
  request: IncomingRequest,
  route: string,
  query: URLSearchParams,
  viewer: EventViewer,
): Promise<DispatchResponse | null> {
  if (request.method !== "GET") return null;
  if (route === "/events") {
    const parsed = publicEventListQuerySchema.safeParse(
      queryObject(query, ["when", "cursor", "limit"]),
    );
    if (!parsed.success) return badRequest();
    return respond(
      await listViewerEvents(deps.db, viewer, parsed.data, deps.clock, "public"),
    );
  }
  const match = /^\/events\/([^/]+)(\/calendar)?$/.exec(route);
  if (!match) return null;
  const eventId = decodeURIComponent(match[1]!);
  if (match[2]) {
    return respond(
      await getViewerEventCalendar(deps.db, viewer, eventId, deps.clock, "public"),
    );
  }
  return respond(await getViewerEvent(deps.db, viewer, eventId, deps.clock, "public"));
}
