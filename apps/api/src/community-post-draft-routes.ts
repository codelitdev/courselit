import {
  createPlatformError,
  type PlatformError,
  type PlatformRequestContext,
  toPublicHttpError,
} from "@codelitdev/platform";
import {
  createCommunityPostDraftBodySchema,
  listCommunityPostDraftsQuerySchema,
  scheduleCommunityPostDraftBodySchema,
  updateCommunityPostDraftBodySchema,
} from "@courselit/api-contract";
import {
  type CommunityPostDraftAuthor,
  createCommunityPostDraft,
  deleteCommunityPostDraft,
  getCommunityPostDraft,
  listCommunityPostDrafts,
  publishCommunityPostDraft,
  scheduleCommunityPostDraft,
  unscheduleCommunityPostDraft,
  updateCommunityPostDraft,
} from "./community-post-drafts.js";
import type { DispatchDeps } from "./deps.js";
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

/**
 * The team's community post drafts and scheduled posts
 * (`/v1/community-post-drafts...`). Credential kind and the policy's
 * permissions are checked before this runs; each draft's space decides the
 * rest (community-post-drafts.ts). Returns null for any other request.
 */
export async function handleCommunityPostDraftRequest(
  deps: DispatchDeps,
  request: IncomingRequest,
  path: string,
  query: URLSearchParams,
  context: AdminContext,
  author: CommunityPostDraftAuthor,
): Promise<DispatchResponse | null> {
  const schoolId = author.schoolId;
  if (path === "/v1/community-post-drafts") {
    if (request.method === "GET") {
      const parsed = listCommunityPostDraftsQuerySchema.safeParse({
        status: query.get("status") ?? undefined,
      });
      if (!parsed.success) return badRequest();
      return respond(
        await listCommunityPostDrafts(deps.db, context, schoolId, parsed.data),
      );
    }
    if (request.method === "POST") {
      const parsed = createCommunityPostDraftBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) return badRequest();
      return respond(
        await createCommunityPostDraft(
          deps.db,
          context,
          author,
          parsed.data,
          deps.clock,
        ),
        201,
      );
    }
    return null;
  }
  const match = /^\/v1\/community-post-drafts\/([^/]+)(\/[a-z]+)?$/.exec(path);
  if (!match) return null;
  const draftId = decodeURIComponent(match[1]!);
  const action = match[2] ?? "";
  if (action === "") {
    if (request.method === "GET") {
      return respond(await getCommunityPostDraft(deps.db, context, schoolId, draftId));
    }
    if (request.method === "PATCH") {
      const parsed = updateCommunityPostDraftBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) return badRequest();
      return respond(
        await updateCommunityPostDraft(
          deps.db,
          context,
          schoolId,
          draftId,
          parsed.data,
          deps.clock,
        ),
      );
    }
    if (request.method === "DELETE") {
      return respond(
        await deleteCommunityPostDraft(deps.db, context, schoolId, draftId),
      );
    }
    return null;
  }
  if (action === "/schedule" && request.method === "POST") {
    const parsed = scheduleCommunityPostDraftBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) return badRequest();
    return respond(
      await scheduleCommunityPostDraft(
        deps.db,
        context,
        schoolId,
        draftId,
        parsed.data,
        deps.clock,
      ),
    );
  }
  if (action === "/unschedule" && request.method === "POST") {
    return respond(
      await unscheduleCommunityPostDraft(
        deps.db,
        context,
        schoolId,
        draftId,
        deps.clock,
      ),
    );
  }
  if (action === "/publish" && request.method === "POST") {
    return respond(
      await publishCommunityPostDraft(deps.db, context, author, draftId, deps.clock),
      201,
    );
  }
  return null;
}
