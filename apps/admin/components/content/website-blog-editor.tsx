"use client";

import type { TextEditorContent } from "@frontlit/text-editor";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AuthGate } from "@/components/auth-gate";
import { BlogFeaturedImage } from "@/components/content/blog-featured-image";
import { ConflictBar } from "@/components/content/conflict-bar";
import { SaveErrorBar } from "@/components/content/save-error-bar";
import { WritingEditorDocumentHeader } from "@/components/content/writing-editor-document-header";
import { WritingEditorShell } from "@/components/content/writing-editor-shell";
import { useSetBreadcrumb } from "@/components/layout/breadcrumb-context";
import { CourseLitLoading } from "@/components/loading";
import { useUnsavedChangesWarning } from "@/components/mails/unsaved-changes";
import { RichTextEditor } from "@/components/products/rich-text-editor";
import { Button } from "@/components/ui/codelit/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/codelit/dialog";
import { Input } from "@/components/ui/codelit/input";
import { Label } from "@/components/ui/codelit/label";
import { Textarea } from "@/components/ui/codelit/textarea";
import { loadSelectedSchool } from "@/lib/school-api";
import { storefrontUrl } from "@/lib/storefront-url";
import { useDraftSaves } from "@/lib/use-draft-saves";
import {
  BLOG_CONFLICT_MESSAGE,
  contentStatusLabel,
  resolveEditorRedirect,
  type WebsiteBlog,
  websiteRequest,
} from "@/lib/website-content";

type BlogDraft = {
  title: string;
  slug: string;
  excerpt: string;
  tags: string;
};

type School = {
  id: string;
  subdomain?: string;
  storefrontHost?: string | null;
  storefrontOrigin?: string | null;
};

const EXCERPT_MAX_LENGTH = 200;

function tagsFromMeta(meta: Record<string, unknown>): string {
  return Array.isArray(meta.tags)
    ? meta.tags.filter((tag): tag is string => typeof tag === "string").join(", ")
    : "";
}

export function WebsiteBlogEditor({ blogId }: { blogId: string }) {
  const searchParams = useSearchParams();
  const redirectTo = resolveEditorRedirect(
    searchParams.get("redirectTo"),
    "/website/blogs",
  );
  const [blog, setBlog] = useState<WebsiteBlog | null>(null);
  const [school, setSchool] = useState<School | null>(null);
  const [draft, setDraft] = useState<BlogDraft>({
    title: "",
    slug: "",
    excerpt: "",
    tags: "",
  });
  const draftRef = useRef<BlogDraft>(draft);
  const metaRef = useRef<Record<string, unknown>>({});
  const timersRef = useRef<
    Partial<Record<keyof BlogDraft, ReturnType<typeof setTimeout>>>
  >({});
  const [loading, setLoading] = useState(true);
  /** The post's own school, even when another tab made a different one active. */
  function schoolId(): string {
    if (!school) throw new Error("The school isn't loaded yet.");
    return school.id;
  }
  const flushEditor = useRef<() => void>(() => {});
  const onFlushChangeReady = useCallback((flush: () => void) => {
    flushEditor.current = flush;
  }, []);
  const {
    saves,
    saving,
    unsaved,
    conflict,
    errors: saveErrors,
  } = useDraftSaves(async (part, value, expectedContentVersion) => {
    const updated = await websiteRequest<WebsiteBlog>(
      schoolId(),
      `/api/v1/school/website/blogs/${encodeURIComponent(blogId)}`,
      { method: "PATCH", body: JSON.stringify({ [part]: value, expectedContentVersion }) },
    );
    setBlog(updated);
    metaRef.current = updated.draftMeta;
    return updated;
  });
  const [publishing, setPublishing] = useState(false);
  const [unpublishOpen, setUnpublishOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const excerptTooLong = draft.excerpt.length > EXCERPT_MAX_LENGTH;
  const excerptError = excerptTooLong
    ? `Excerpt must be ${EXCERPT_MAX_LENGTH} characters or fewer.`
    : (saveErrors.excerpt ?? null);
  const liveBlogUrl =
    blog && blog.status !== "draft" && school
      ? storefrontUrl(`/blog/${encodeURIComponent(blog.slug)}`, school.storefrontOrigin)
      : null;

  useSetBreadcrumb([
    { label: "Blogs", href: "/blogs" },
    { label: blog?.draftTitle || "Edit blog" },
  ]);

  useEffect(() => {
    setSettingsOpen(window.matchMedia("(min-width: 768px)").matches);
  }, []);

  useEffect(() => {
    let active = true;
    saves.reset();
    setLoading(true);
    void loadSelectedSchool<School>()
      .then(async (selectedSchool) => ({
        selectedSchool,
        loaded: await websiteRequest<WebsiteBlog>(
          selectedSchool.id,
          `/api/v1/school/website/blogs/${encodeURIComponent(blogId)}`,
        ),
      }))
      .then(({ loaded, selectedSchool }) => {
        if (!active) return;
        const nextDraft = {
          title: loaded.draftTitle,
          slug: loaded.slug,
          excerpt: loaded.draftExcerpt ?? "",
          tags: tagsFromMeta(loaded.draftMeta),
        };
        metaRef.current = loaded.draftMeta;
        draftRef.current = nextDraft;
        setDraft(nextDraft);
        saves.reset(loaded.contentVersion);
        setBlog(loaded);
        setSchool(selectedSchool);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (active) {
          setError(caught instanceof Error ? caught.message : "Unable to load blog.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      // Save what was typed just before leaving.
      flushFields();
    };
  }, [blogId, saves]);

  function setDraftValue(field: keyof BlogDraft, value: string) {
    const nextDraft = { ...draftRef.current, [field]: value };
    draftRef.current = nextDraft;
    setDraft(nextDraft);
  }

  // Edits save in the background; ask only about those that couldn't be saved.
  useUnsavedChangesWarning(
    (excerptTooLong && !conflict) || Object.keys(saveErrors).length > 0,
    async () => {
      flushTyping();
      return (await saves.flush()) && !excerptTooLong;
    },
  );

  function saveField(field: keyof BlogDraft) {
    const current = draftRef.current;
    if (field === "title") saves.save("title", current.title);
    if (field === "excerpt" && current.excerpt.length <= EXCERPT_MAX_LENGTH) {
      saves.save("excerpt", current.excerpt);
    }
    if (field === "tags") {
      saves.save("meta", {
        ...metaRef.current,
        tags: current.tags
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
      });
    }
  }

  function scheduleSave(field: keyof BlogDraft) {
    const existing = timersRef.current[field];
    if (existing) clearTimeout(existing);
    timersRef.current[field] = setTimeout(() => {
      delete timersRef.current[field];
      saveField(field);
    }, 600);
  }

  /** Saves the fields still waiting for a pause in typing. */
  function flushFields() {
    for (const field of Object.keys(timersRef.current) as Array<keyof BlogDraft>) {
      clearTimeout(timersRef.current[field]);
      delete timersRef.current[field];
      saveField(field);
    }
  }

  /** Hands over every edit still waiting for a pause in typing. */
  function flushTyping() {
    flushFields();
    flushEditor.current();
  }

  function handleSlugSave() {
    const nextSlug = draftRef.current.slug.trim().replace(/^\/+|\/+$/g, "");
    if (!nextSlug || nextSlug === blog?.slug) {
      saves.drop("slug");
      return;
    }
    saves.save("slug", nextSlug);
  }

  function handleContentChange(content: unknown) {
    if (!content || typeof content !== "object" || !("type" in content)) return;
    if ((content as { type?: unknown }).type !== "doc") return;
    saves.save("content", content as TextEditorContent);
  }

  async function handlePublish() {
    if (draftRef.current.excerpt.length > EXCERPT_MAX_LENGTH) return;
    setPublishing(true);
    setError(null);
    try {
      flushTyping();
      const published = await saves.publish((expectedContentVersion) =>
        websiteRequest<WebsiteBlog>(
          schoolId(),
          `/api/v1/school/website/blogs/${encodeURIComponent(blogId)}/publish`,
          { method: "POST", body: JSON.stringify({ expectedContentVersion }) },
        ),
      );
      // The save error says why; publishing now would leave these edits out.
      if (!published) return;
      setBlog(published);
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : "Unable to publish blog.");
    } finally {
      setPublishing(false);
    }
  }

  async function handleUnpublish() {
    setPublishing(true);
    setError(null);
    try {
      const unpublished = await websiteRequest<WebsiteBlog>(
        schoolId(),
        `/api/v1/school/website/blogs/${encodeURIComponent(blogId)}/unpublish`,
        { method: "POST" },
      );
      setBlog(unpublished);
      setUnpublishOpen(false);
      toast.success("The post is off your site. It's saved here as a draft.");
    } catch (caught: unknown) {
      setUnpublishOpen(false);
      setError(caught instanceof Error ? caught.message : "Unable to unpublish blog.");
    } finally {
      setPublishing(false);
    }
  }

  async function handleDiscard() {
    setPublishing(true);
    setError(null);
    try {
      // Let pending saves land first, so they can't recreate the draft.
      flushTyping();
      const reverted = await saves.discard((expectedContentVersion) =>
        websiteRequest<WebsiteBlog>(
          schoolId(),
          `/api/v1/school/website/blogs/${encodeURIComponent(blogId)}/discard-draft`,
          { method: "POST", body: JSON.stringify({ expectedContentVersion }) },
        ),
      );
      if (!reverted) return;
      const nextDraft = {
        title: reverted.draftTitle,
        slug: reverted.slug,
        excerpt: reverted.draftExcerpt ?? "",
        tags: tagsFromMeta(reverted.draftMeta),
      };
      metaRef.current = reverted.draftMeta;
      draftRef.current = nextDraft;
      setDraft(nextDraft);
      setBlog(reverted);
      setResetKey((key) => key + 1);
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : "Unable to discard changes.");
    } finally {
      setPublishing(false);
    }
  }

  return (
    <AuthGate>
      {blog ? (
        <WritingEditorShell
          backHref={redirectTo}
          backLabel="Blogs"
          contextLabel="Blog"
          title={draft.title || "Untitled blog"}
          statusLabel={contentStatusLabel(blog.status)}
          saveStatus={
            saving
              ? { kind: "saving" }
              : conflict
                ? { kind: "error", message: "Changed elsewhere" }
                : unsaved
                  ? { kind: "error", message: "Not saved" }
                  : { kind: "saved", at: blog.updatedAt ?? null }
          }
          preview={{
            label: "View live blog post",
            href: liveBlogUrl,
            unavailableLabel: "Publish this blog before viewing it",
          }}
          actions={
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void handleDiscard()}
                disabled={
                  publishing || saving || conflict || blog.status === "published"
                }
                className="hidden sm:inline-flex"
              >
                Discard draft
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => void handlePublish()}
                disabled={
                  publishing ||
                  saving ||
                  conflict ||
                  (blog.status === "published" && !unsaved)
                }
              >
                {publishing ? "Publishing…" : "Publish changes"}
              </Button>
            </>
          }
          settingsOpen={settingsOpen}
          onSettingsOpenChange={setSettingsOpen}
          settings={
            <div className="space-y-7">
              <div>
                <Label htmlFor="website-blog-slug">Slug</Label>
                <div className="mt-1 flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">/blog/</span>
                  <Input
                    id="website-blog-slug"
                    value={draft.slug}
                    onChange={(event) => setDraftValue("slug", event.target.value)}
                    onBlur={handleSlugSave}
                    disabled={saving || publishing}
                  />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Changing this updates the public URL immediately.
                </p>
              </div>

              <div>
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor="website-blog-excerpt">Excerpt</Label>
                  <span
                    className={
                      excerptTooLong
                        ? "text-xs tabular-nums text-destructive"
                        : "text-xs tabular-nums text-muted-foreground"
                    }
                  >
                    {draft.excerpt.length}/{EXCERPT_MAX_LENGTH} characters
                  </span>
                </div>
                <Textarea
                  id="website-blog-excerpt"
                  value={draft.excerpt}
                  aria-invalid={Boolean(excerptError)}
                  aria-describedby={
                    excerptError ? "website-blog-excerpt-error" : undefined
                  }
                  onChange={(event) => {
                    setDraftValue("excerpt", event.target.value);
                    scheduleSave("excerpt");
                  }}
                  placeholder="A short description for blog listings."
                  className="mt-1 min-h-28"
                  disabled={saving || publishing}
                />
                {excerptError ? (
                  <p
                    id="website-blog-excerpt-error"
                    className="mt-1 text-sm text-destructive"
                    role="alert"
                  >
                    {excerptError}
                  </p>
                ) : null}
              </div>

              <div>
                <Label htmlFor="website-blog-tags">Tags</Label>
                <Input
                  id="website-blog-tags"
                  value={draft.tags}
                  onChange={(event) => {
                    setDraftValue("tags", event.target.value);
                    scheduleSave("tags");
                  }}
                  placeholder="Product, engineering, launch"
                  className="mt-1"
                  disabled={saving || publishing}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Separate tags with commas.
                </p>
              </div>

              {school ? (
                <BlogFeaturedImage
                  school={school}
                  value={blog.draftFeaturedImage}
                  disabled={saving || publishing || conflict}
                  onChange={(value) => saves.save("featuredImage", value)}
                />
              ) : null}

              <div className="border-t pt-6">
                <h3 className="text-sm font-semibold">Publishing</h3>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  Your title, excerpt, tags, and article content go live together when
                  you publish changes.
                </p>
                {blog.status !== "draft" ? (
                  <div className="mt-4 flex items-center justify-between gap-3 rounded-md border px-4 py-3">
                    <p className="text-sm text-muted-foreground">
                      Take it off your site. Your writing stays here as a draft.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={saving || publishing || conflict}
                      onClick={() => setUnpublishOpen(true)}
                    >
                      Unpublish
                    </Button>
                  </div>
                ) : null}
                <Dialog open={unpublishOpen} onOpenChange={setUnpublishOpen}>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>Unpublish this post?</DialogTitle>
                      <DialogDescription>
                        It disappears from your blog and its link stops working. Your
                        writing stays here as a draft, and you can publish it again any
                        time.
                      </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setUnpublishOpen(false)}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        disabled={publishing}
                        onClick={() => void handleUnpublish()}
                      >
                        {publishing ? "Unpublishing…" : "Unpublish"}
                      </Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              </div>
            </div>
          }
        >
          <div className="flex h-full min-h-0 flex-col">
            {error ? (
              <p
                className="shrink-0 border-b border-destructive/30 bg-destructive/10 px-6 py-2 text-sm text-destructive"
                role="alert"
              >
                {error}
              </p>
            ) : null}
            {conflict ? <ConflictBar message={BLOG_CONFLICT_MESSAGE} /> : null}
            <SaveErrorBar
              errors={saveErrors}
              saving={saving}
              onRetry={() => void saves.flush()}
            />
            {school ? (
              // Fills the space left, so only the document scrolls and the
              // messages above it stay in view.
              <div className="min-h-0 flex-1 [&>div]:flex [&>div]:h-full [&>div]:flex-col">
                <RichTextEditor
                  key={resetKey}
                  school={school}
                  purpose="blog_artwork"
                  initialContent={blog.draftContent}
                  editable={!conflict}
                  onChange={handleContentChange}
                  onFlushChangeReady={onFlushChangeReady}
                  placeholder="Start writing…"
                  className="writing-editor h-full min-h-0 gap-0 overflow-x-hidden overflow-y-auto border-0"
                  contentClassName="max-w-[46rem]"
                  editorClassName="writing-editor-content min-h-[420px]"
                  beforeContent={
                    <WritingEditorDocumentHeader
                      title={draft.title}
                      description={draft.excerpt}
                      onTitleChange={(value) => {
                        setDraftValue("title", value);
                        scheduleSave("title");
                      }}
                      onDescriptionChange={(value) => {
                        setDraftValue("excerpt", value);
                        scheduleSave("excerpt");
                      }}
                    />
                  }
                />
              </div>
            ) : null}
          </div>
        </WritingEditorShell>
      ) : (
        <main
          data-full-screen-editor
          className="flex h-full min-h-0 w-full items-center justify-center overflow-hidden bg-background"
        >
          <div className="px-6 text-center">
            {loading ? <CourseLitLoading label="Loading blog…" /> : null}
            {error ? (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        </main>
      )}
    </AuthGate>
  );
}
