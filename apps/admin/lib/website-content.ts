import type { MediaRef } from "@courselit/api-contract";
import { safeRedirectPath } from "@courselit/api-contract/safe-redirect";
import type { TextEditorContent } from "@frontlit/text-editor";
import { DraftConflictError } from "./draft-saves";
import { PRIVATE_IMAGE_MESSAGE } from "./private-image";

export type WebsiteContentStatus = "draft" | "published" | "published_with_changes";

export type WebsiteWidget = {
  widgetId: string;
  name: string;
  deletable: boolean;
  moveable: boolean;
  shared: boolean;
  settings?: Record<string, unknown>;
};

export type WebsiteTheme = {
  themeId: string;
  name: string;
  style: Record<string, unknown>;
  createdAt: string | null;
  updatedAt: string | null;
};

export type WebsiteSettings = {
  title: string | null;
  subtitle: string | null;
  logo: MediaRef | null;
  themeId: string | null;
};

export type WebsitePage = {
  pageId: string;
  /** Sent back as `expectedContentVersion` with changes to the draft. */
  contentVersion: number;
  name: string;
  slug: string;
  deletable: boolean;
  /** The page's own content vs what's live. */
  status: WebsiteContentStatus;
  /** The site's shared header/footer have unpublished edits; publishing any
   * page takes them live and discarding any page's draft resets them. */
  sharedWidgetsHaveChanges?: boolean;
  layout: WebsiteWidget[];
  draftLayout: WebsiteWidget[];
  title?: string | null;
  description?: string | null;
  socialImage?: Record<string, unknown> | null;
  robotsAllowed?: boolean | null;
  draftTitle?: string | null;
  draftDescription?: string | null;
  draftSocialImage?: Record<string, unknown> | null;
  draftRobotsAllowed?: boolean | null;
  /** CourseLit attaches these fields when the page is a product/community
   * sales page so the editor can render its real blocks without URL state. */
  salesResourceType?: "product" | "community" | null;
  salesResourceId?: string | null;
  salesResourceKind?: "course" | "download" | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type WebsiteBlog = {
  blogId: string;
  /** Sent back as `expectedContentVersion` with changes to the draft. */
  contentVersion: number;
  slug: string;
  status: WebsiteContentStatus;
  featuredImage?: MediaRef | null;
  draftFeaturedImage?: MediaRef | null;
  draftTitle: string;
  draftContent: TextEditorContent;
  draftExcerpt?: string | null;
  draftMeta: Record<string, unknown>;
  updatedAt?: string | null;
};

const REASONS: Record<string, string> = {
  body_too_large: "This is too long to save. Shorten it or split it in two.",
  private_media_not_allowed: PRIVATE_IMAGE_MESSAGE,
  blog_content_required: "This post is empty. Write something before you publish it.",
};

const DRAFT_CONFLICT_MESSAGE =
  "This was changed elsewhere since you opened it. Reload to see the latest version.";

export const PAGE_CONFLICT_MESSAGE =
  "This page, or the header or footer your pages share, was changed elsewhere (by someone else or an agent) since you opened it. Reload to see the latest version. Your recent edits here were not saved.";

export const BLOG_CONFLICT_MESSAGE =
  "This post was changed elsewhere (by someone else or an agent) since you opened it. Reload to see the latest version. Your recent edits here were not saved.";

/** The draft changed since it was read, unlike other 409s (a taken URL). */
function isDraftConflict(status: number, body: unknown): boolean {
  const { details } = (body ?? {}) as { details?: { reason?: string } | null };
  return status === 409 && details?.reason === "content_version_mismatch";
}

/** What to show when the API refuses a change to a page or post. */
export function websiteErrorMessage(body: unknown): string {
  const { message, details } = (body ?? {}) as {
    message?: string;
    details?: { reason?: string } | null;
  };
  return (
    REASONS[details?.reason ?? ""] || message || "Unable to save website content."
  );
}

export async function websiteRequest<T>(
  schoolId: string,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers: {
      "x-school-id": schoolId,
      ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
      ...init?.headers,
    },
  }).catch(() => {
    throw new Error("Couldn't reach the server.");
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    if (isDraftConflict(response.status, body)) {
      throw new DraftConflictError(DRAFT_CONFLICT_MESSAGE);
    }
    throw new Error(websiteErrorMessage(body));
  }
  return (await response.json()) as T;
}

export function contentStatusLabel(status: WebsiteContentStatus): string {
  if (status === "published_with_changes") return "Published · changes";
  return status === "published" ? "Published" : "Draft";
}

export function resolveEditorRedirect(value: string | null, fallback: string): string {
  return safeRedirectPath(value, fallback);
}
