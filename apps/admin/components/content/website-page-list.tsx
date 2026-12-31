"use client";

import type { MediaRef } from "@courselit/api-contract";
import { FileText, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AuthGate } from "@/components/auth-gate";
import { DocsResources } from "@/components/docs-resources";
import { EmptyState } from "@/components/empty-state";
import { FeaturedCard } from "@/components/featured-card";
import { PageHeader } from "@/components/layout/page-header";
import { CourseLitLoading } from "@/components/loading";
import { Button } from "@/components/ui/codelit/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/codelit/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/codelit/dropdown-menu";
import { Input } from "@/components/ui/codelit/input";
import { Label } from "@/components/ui/codelit/label";
import { PermissionMessage } from "@/components/permission-message";
import { loadSelectedSchool, schoolRequest } from "@/lib/school-api";
import {
  hasSchoolPermission,
  type SchoolWithPermissions,
} from "@/lib/school-permissions";

type WebsiteContent = {
  id: string;
  name: string;
  kind: "page" | "blog";
  slug: string;
  status: "draft" | "published" | "published_with_changes";
  /** Pages only: the shared header/footer have unpublished edits. */
  sharedWidgetsHaveChanges?: boolean;
  deletable: boolean;
  featuredImage?: MediaRef | null;
  excerpt?: string | null;
  updatedAt?: string | null;
};

type ListedSchool = SchoolWithPermissions & { id: string };

function imageUrl(image: MediaRef | null | undefined): string | null {
  return image?.thumbnailUrl ?? image?.url ?? null;
}

function formatUpdatedAt(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return null;
  return `Updated ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date)}`;
}

function contentStatusLabel(status: WebsiteContent["status"]): string {
  if (status === "published_with_changes") return "Published · changes";
  return status === "published" ? "Published" : "Draft";
}

export function WebsitePageList({ onlyBlogs = false }: { onlyBlogs?: boolean }) {
  const router = useRouter();
  const [pages, setPages] = useState<WebsiteContent[]>([]);
  /** The listed school, even when another tab makes a different one active. */
  const [school, setSchool] = useState<ListedSchool | null>(null);
  const schoolId = school?.id ?? null;
  const canRead = !school || hasSchoolPermission(school, "storefront:read");
  const canCreate = hasSchoolPermission(school, "storefront:write");
  const canDelete = hasSchoolPermission(school, "storefront:publish");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const createFormRef = useRef({ name: "" });
  const [pageToDelete, setPageToDelete] = useState<WebsiteContent | null>(null);
  const [deleting, setDeleting] = useState(false);
  const editorReturnPath = onlyBlogs ? "/website/blogs" : "/website/pages";

  useEffect(() => {
    let active = true;
    const endpoint = onlyBlogs
      ? "/api/v1/school/website/blogs"
      : "/api/v1/school/website/pages";
    void loadSelectedSchool<ListedSchool>()
      .then(async (school) => {
        if (active) setSchool(school);
        if (!hasSchoolPermission(school, "storefront:read")) return null;
        const response = await schoolRequest<{ items?: WebsiteContent[] }>(
          school.id,
          endpoint,
        );
        if (!response.ok) {
          throw new Error(
            response.status === 409
              ? "Website content is still being connected for this school."
              : "Unable to load pages.",
          );
        }
        return response.body;
      })
      .then((pagesBody) => {
        if (!active) return;
        setPages(pagesBody?.items ?? []);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (active) {
          setError(caught instanceof Error ? caught.message : "Unable to load pages.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [onlyBlogs]);

  const visiblePages = useMemo(
    () => (onlyBlogs ? pages.filter((page) => page.kind === "blog") : pages),
    [onlyBlogs, pages],
  );

  function openCreateDialog() {
    createFormRef.current.name = "";
    setCreateName("");
    setCreateError(null);
    setCreateOpen(true);
  }

  async function createPage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = createFormRef.current.name.trim();
    if (!name) {
      setCreateError(`Enter a ${onlyBlogs ? "post" : "page"} name.`);
      return;
    }

    if (!schoolId) return;
    setCreating(true);
    setCreateError(null);
    try {
      const response = await schoolRequest<WebsiteContent & { message?: string }>(
        schoolId,
        onlyBlogs ? "/api/v1/school/website/blogs" : "/api/v1/school/website/pages",
        { method: "POST", body: onlyBlogs ? { title: name } : { name } },
      );
      const page = response.body;
      if (!response.ok || !page) {
        throw new Error(
          page?.message || `Unable to create the ${onlyBlogs ? "post" : "page"}.`,
        );
      }
      setCreateOpen(false);
      setCreateName("");
      createFormRef.current.name = "";
      if (onlyBlogs) {
        router.push(
          `/website/blogs/${encodeURIComponent(page.id)}/edit?redirectTo=${encodeURIComponent(editorReturnPath)}`,
        );
      } else {
        setPages((current) => [page, ...current]);
      }
    } catch (caught: unknown) {
      setCreateError(
        caught instanceof Error
          ? caught.message
          : `Unable to create the ${onlyBlogs ? "post" : "page"}.`,
      );
    } finally {
      setCreating(false);
    }
  }

  async function deletePage() {
    if (!pageToDelete || !schoolId) return;
    const kind = onlyBlogs ? "post" : "page";
    setDeleting(true);
    try {
      const response = await schoolRequest<{ message?: string }>(
        schoolId,
        `/api/v1/school/website/${onlyBlogs ? "blogs" : "pages"}/${encodeURIComponent(pageToDelete.id)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        throw new Error(response.body?.message || `Unable to delete the ${kind}.`);
      }
      setPages((current) => current.filter((page) => page.id !== pageToDelete.id));
      setPageToDelete(null);
      toast.success(onlyBlogs ? "Post deleted." : "Page deleted.");
    } catch (caught: unknown) {
      toast.error(
        caught instanceof Error ? caught.message : `Unable to delete the ${kind}.`,
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <AuthGate>
      <main className="page-shell">
        <PageHeader
          title={onlyBlogs ? "Blogs" : "Pages"}
          description={
            onlyBlogs
              ? "Blog posts created by this school."
              : "Pages created by this school."
          }
          action={
            canCreate ? (
              <Button type="button" onClick={openCreateDialog}>
                <Plus className="size-4" />
                {onlyBlogs ? "New post" : "New page"}
              </Button>
            ) : null
          }
        />
        {canRead ? null : <PermissionMessage permission="storefront:read" />}
        {loading ? <CourseLitLoading className="justify-start" /> : null}
        {error ? (
          <section className="rounded-xl border border-dashed p-10 text-center">
            <p className="text-sm text-destructive">{error}</p>
            <Button
              className="mt-4"
              variant="outline"
              onClick={() => window.location.reload()}
            >
              Try again
            </Button>
          </section>
        ) : null}
        {canRead && !loading && !error && visiblePages.length === 0 ? (
          <EmptyState
            icon={FileText}
            title={onlyBlogs ? "No blog posts yet" : "No pages yet"}
            description={
              onlyBlogs
                ? "Posts you write show up here."
                : "Pages you add show up here."
            }
            action={
              canCreate ? (
                <Button onClick={openCreateDialog}>
                  <Plus className="size-4" />
                  {onlyBlogs ? "New post" : "New page"}
                </Button>
              ) : null
            }
          />
        ) : null}
        {!loading &&
        !error &&
        !onlyBlogs &&
        pages.some((page) => page.sharedWidgetsHaveChanges) ? (
          <p
            role="status"
            data-testid="shared-changes-notice"
            className="rounded-md bg-[var(--warning-soft)] px-4 py-3 text-sm text-[var(--warning)]"
          >
            The header or footer has unpublished edits. They are shared by every page:
            publishing any page takes them live, and discarding any page&apos;s changes
            resets them.
          </p>
        ) : null}
        {!loading && !error && visiblePages.length > 0 ? (
          <section
            className="grid gap-x-4 gap-y-3 md:grid-cols-2 lg:grid-cols-3"
            aria-label={onlyBlogs ? "Blogs" : "Pages"}
          >
            {visiblePages.map((page) => (
              <div key={page.id} className="relative">
                <FeaturedCard
                  href={`${onlyBlogs ? "/website/blogs" : "/pages"}/${encodeURIComponent(page.id)}/edit?redirectTo=${encodeURIComponent(editorReturnPath)}`}
                  title={page.name}
                  imageUrl={imageUrl(page.featuredImage)}
                  imageAlt={page.name}
                >
                  {!onlyBlogs ? (
                    page.excerpt ? (
                      <p className="mt-2 line-clamp-2 min-h-10 text-sm text-muted-foreground">
                        {page.excerpt}
                      </p>
                    ) : (
                      <p className="mt-2 min-h-10 text-sm text-muted-foreground">
                        No description
                      </p>
                    )
                  ) : null}
                  <div className="mt-3 flex items-center justify-between gap-3">
                    {!onlyBlogs ? (
                      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium">
                        <FileText className="size-3.5" />
                        Page
                      </span>
                    ) : null}
                    <span className="rounded-md border px-2 py-1 text-xs text-muted-foreground">
                      {contentStatusLabel(page.status)}
                    </span>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-3 text-xs text-muted-foreground">
                    <span className="truncate">/{page.slug}</span>
                    <span className="shrink-0">
                      {formatUpdatedAt(page.updatedAt) ?? "Not updated yet"}
                    </span>
                  </div>
                </FeaturedCard>
                {page.deletable && canDelete ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="secondary"
                        size="sm"
                        className="absolute right-2 top-2 px-2"
                        aria-label={`Actions for ${page.name}`}
                      >
                        <MoreHorizontal className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        variant="destructive"
                        onSelect={() => setPageToDelete(page)}
                      >
                        <Trash2 className="size-4" />
                        {onlyBlogs ? "Delete post" : "Delete page"}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
            ))}
          </section>
        ) : null}
        <DocsResources area={onlyBlogs ? "blogs" : "pages"} />
      </main>
      <Dialog
        open={pageToDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setPageToDelete(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{onlyBlogs ? "Delete post?" : "Delete page?"}</DialogTitle>
            <DialogDescription>
              {pageToDelete?.name} will be removed from your website. Images and files
              used only by this {onlyBlogs ? "post" : "page"} are deleted from the media
              library. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setPageToDelete(null)}
              disabled={deleting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void deletePage()}
              disabled={deleting}
            >
              {deleting ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <form onSubmit={createPage}>
            <DialogHeader>
              <DialogTitle>{onlyBlogs ? "New post" : "New page"}</DialogTitle>
              <DialogDescription>
                {onlyBlogs
                  ? "Create a post for your school's blog."
                  : "Create a page for your school website."}
              </DialogDescription>
            </DialogHeader>
            <div className="mt-5 space-y-2">
              <Label htmlFor="website-page-name">Name</Label>
              <Input
                id="website-page-name"
                value={createName}
                onChange={(event) => {
                  createFormRef.current.name = event.target.value;
                  setCreateName(event.target.value);
                }}
                placeholder={onlyBlogs ? "My first post" : "About us"}
                autoFocus
                disabled={creating}
              />
              {createError ? (
                <p className="text-sm text-destructive" role="alert">
                  {createError}
                </p>
              ) : null}
            </div>
            <DialogFooter className="mt-6">
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
                disabled={creating}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={creating || !createName.trim()}>
                {creating ? "Creating…" : onlyBlogs ? "Create post" : "Create page"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </AuthGate>
  );
}
