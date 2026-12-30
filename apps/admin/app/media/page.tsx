"use client";

import { MediaUploadDialog, type SelectedMedia } from "@frontlit/media-uploader";
import Image from "next/image";
import { useEffect, useState } from "react";
import { DocsResources } from "@/components/docs-resources";
import { PageHeader } from "@/components/layout/page-header";
import { CourseLitLoading } from "@/components/loading";
import { RestrictedPage } from "@/components/permission-message";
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
import { StatusBadge } from "@/components/ui/codelit/onboarding-ui";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import {
  type CourseLitMedia,
  listCourseLitMedia,
  type MediaCategory,
  useCourseLitMediaUploader,
} from "@/lib/course-media-uploader";
import { usePlanFeatures } from "@/lib/plan-features";
import { NETWORK_ERROR_MESSAGE, responseMessage } from "@/lib/response-message";
import { hasSchoolPermission } from "@/lib/school-permissions";
import { AuthGate } from "../../components/auth-gate";

type School = {
  id: string;
  name: string;
  permissions?: readonly string[];
  selected?: boolean;
};

export default function MediaPage() {
  const [school, setSchool] = useState<School | null>(null);
  const [items, setItems] = useState<CourseLitMedia[]>([]);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<MediaCategory>("library");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [altTextItem, setAltTextItem] = useState<CourseLitMedia | null>(null);
  const [altTextDraft, setAltTextDraft] = useState("");
  const [deleteItem, setDeleteItem] = useState<CourseLitMedia | null>(null);
  const [busy, setBusy] = useState(false);
  /** Why the open dialog's change failed. */
  const [dialogError, setDialogError] = useState<string | null>(null);
  const { maxUploadBytes } = usePlanFeatures(school?.id);
  // Files uploaded here have no place of use yet, so they stay private: a
  // private file can't leak, and the pickers for public places skip it.
  const adapters = useCourseLitMediaUploader({
    schoolId: school?.id ?? "",
    purpose: "product_content",
    accessPolicy: "private",
  });

  async function load(selected: School, nextSearch = search, nextCategory = category) {
    try {
      setItems(await listCourseLitMedia(selected.id, nextSearch, nextCategory));
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load media.");
    }
  }

  useEffect(() => {
    void fetch("/api/v1/schools", { credentials: "include", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { items: [] }))
      .then(async (body: { items?: School[] }) => {
        const selected =
          body.items?.find((item) => item.selected) ?? body.items?.[0] ?? null;
        setSchool(selected);
        if (selected && hasSchoolPermission(selected, "media:read")) {
          try {
            setItems(await listCourseLitMedia(selected.id, "", "library"));
          } catch (caught) {
            setError(
              caught instanceof Error ? caught.message : "Unable to load media.",
            );
          }
        }
      })
      .catch(() => setError("Unable to load the media library."))
      .finally(() => setLoading(false));
    // The initial request intentionally runs once for the selected school.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function addSelectedMedia(selected: SelectedMedia<CourseLitMedia>) {
    if (!selected.media) {
      setError("Only uploaded media can be added to the media library.");
      return;
    }
    const media = selected.media;
    if (category !== "library") {
      if (school) void load(school, search, category);
      return;
    }
    setItems((current) => [media, ...current.filter((item) => item.id !== media.id)]);
    setError(null);
  }

  function openAltText(item: CourseLitMedia) {
    setAltTextItem(item);
    setAltTextDraft(item.altText);
    setDialogError(null);
  }

  async function saveAltText() {
    const item = altTextItem;
    if (!item || !school) return;
    setBusy(true);
    setDialogError(null);
    try {
      const response = await fetch(`/api/v1/media/${item.id}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "x-school-id": school.id,
        },
        credentials: "include",
        body: JSON.stringify({ altText: altTextDraft }),
      });
      if (!response.ok) {
        setDialogError(await responseMessage(response, "Unable to save the alt text."));
        return;
      }
      const updated = (await response.json()) as CourseLitMedia;
      setItems((current) =>
        current.map((entry) =>
          entry.id === updated.id
            ? { ...updated, url: updated.canonicalUrl, alt: updated.altText || null }
            : entry,
        ),
      );
      setAltTextItem(null);
    } catch {
      setDialogError(NETWORK_ERROR_MESSAGE);
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    const item = deleteItem;
    if (!item || !school || item.usageCount > 0) return;
    setBusy(true);
    setDialogError(null);
    try {
      const response = await fetch(`/api/v1/media/${item.id}`, {
        method: "DELETE",
        headers: { "x-school-id": school.id },
        credentials: "include",
      });
      if (!response.ok) {
        setDialogError(
          await responseMessage(response, "Unable to delete this file.", {
            media_in_use: "Only unused media can be deleted.",
          }),
        );
        return;
      }
      setItems((current) => current.filter((entry) => entry.id !== item.id));
      setDeleteItem(null);
    } catch {
      setDialogError(NETWORK_ERROR_MESSAGE);
    } finally {
      setBusy(false);
    }
  }

  const canWrite = hasSchoolPermission(school, "media:write");
  const canDelete = hasSchoolPermission(school, "media:delete");

  if (school && !hasSchoolPermission(school, "media:read")) {
    return <RestrictedPage title="Media library" permission="media:read" />;
  }

  return (
    <AuthGate>
      <main className="page-shell">
        {loading ? <CourseLitLoading label="Loading media library…" /> : null}
        <PageHeader
          title="Media library"
          description="Upload once, reuse safely, and see where assets are used."
        />

        <section className="rounded-xl border bg-card p-5 space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="grid gap-1 text-sm">
              <span className="font-medium">Category</span>
              <Select
                value={category}
                onValueChange={(value) => {
                  const nextCategory = value as MediaCategory;
                  setCategory(nextCategory);
                  if (school) void load(school, search, nextCategory);
                }}
              >
                <SelectTrigger className="w-44" aria-label="Folder">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="library">Media library</SelectItem>
                  <SelectItem value="user_uploads">User uploads</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <form
              className="flex min-w-[16rem] flex-1 gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (school) void load(school);
              }}
            >
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search file names or types"
                aria-label="Search media"
                className="h-9 min-w-0 flex-1 rounded-md border bg-background px-3 text-sm"
              />
              <Button type="submit" variant="outline">
                Search
              </Button>
            </form>
            {school && canWrite ? (
              <MediaUploadDialog<CourseLitMedia>
                {...adapters}
                open={uploadOpen}
                onOpenChange={setUploadOpen}
                title="Upload media"
                allowExistingMedia={false}
                allowUnsplash={false}
                maxUploadBytes={maxUploadBytes}
                onSelect={addSelectedMedia}
              >
                <Button type="button" onClick={() => setError(null)}>
                  Upload media
                </Button>
              </MediaUploadDialog>
            ) : null}
          </div>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </section>

        {items.length === 0 ? (
          <div className="rounded-xl border border-dashed p-12 text-center text-sm text-muted-foreground">
            No media in this school yet.
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((item) => (
              <article
                key={item.id}
                className="overflow-hidden rounded-xl border bg-card"
              >
                {item.thumbnailUrl ? (
                  <Image
                    src={item.thumbnailUrl}
                    alt={item.altText}
                    width={640}
                    height={360}
                    unoptimized
                    className="aspect-video w-full object-cover"
                  />
                ) : (
                  <div className="flex aspect-video items-center justify-center bg-muted text-sm text-muted-foreground">
                    {item.mimeType}
                  </div>
                )}
                <div className="space-y-3 p-4">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="truncate font-medium" title={item.fileName}>
                        {item.fileName}
                      </h2>
                      <StatusBadge
                        tone={item.accessPolicy === "public" ? "accent" : "muted"}
                      >
                        {item.accessPolicy === "public" ? "Public" : "Private"}
                      </StatusBadge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {item.mimeType} · {item.usageCount} reference
                      {item.usageCount === 1 ? "" : "s"}
                    </p>
                    {item.altText ? (
                      <p
                        className="mt-1 truncate text-xs text-muted-foreground"
                        title={item.altText}
                      >
                        Alt: {item.altText}
                      </p>
                    ) : (
                      <p className="mt-1 text-xs italic text-muted-foreground">
                        No alt text
                      </p>
                    )}
                  </div>
                  <div className="flex gap-2">
                    {canWrite ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => openAltText(item)}
                      >
                        Edit alt text
                      </Button>
                    ) : null}
                    {canDelete ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={item.usageCount > 0}
                        onClick={() => {
                          setDialogError(null);
                          setDeleteItem(item);
                        }}
                      >
                        Delete
                      </Button>
                    ) : null}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}

        <DocsResources area="media" />
        <Dialog
          open={altTextItem !== null}
          onOpenChange={(open) => {
            if (!open && !busy) setAltTextItem(null);
          }}
        >
          <DialogContent>
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                void saveAltText();
              }}
            >
              <DialogHeader>
                <DialogTitle>Edit alt text</DialogTitle>
                <DialogDescription>
                  Describe {altTextItem?.fileName ?? "this file"} for people using
                  screen readers.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-1.5">
                <Label htmlFor="media-alt-text">Alt text</Label>
                <Input
                  id="media-alt-text"
                  value={altTextDraft}
                  maxLength={1000}
                  onChange={(event) => setAltTextDraft(event.target.value)}
                  disabled={busy}
                  autoFocus
                />
              </div>
              {dialogError ? (
                <p className="text-sm text-destructive" role="alert">
                  {dialogError}
                </p>
              ) : null}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setAltTextItem(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={busy}>
                  {busy ? "Saving…" : "Save"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        <Dialog
          open={deleteItem !== null}
          onOpenChange={(open) => {
            if (!open && !busy) setDeleteItem(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete media?</DialogTitle>
              <DialogDescription>
                {deleteItem?.fileName ?? "This file"} will be removed from your media
                library. This can't be undone.
              </DialogDescription>
            </DialogHeader>
            {dialogError ? (
              <p className="text-sm text-destructive" role="alert">
                {dialogError}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setDeleteItem(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={busy}
                onClick={() => void confirmDelete()}
              >
                {busy ? "Deleting…" : "Delete"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </main>
    </AuthGate>
  );
}
