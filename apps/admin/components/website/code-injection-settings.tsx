"use client";

import { Badge } from "@codelitdev/design-system";
import type {
  CodeSnippet,
  CodeSnippetInput,
  CookieConsentSettings,
  OptionalCookieCategory,
} from "@courselit/api-contract";
import { AlertTriangle, Code, Cookie, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { SettingsCard } from "@/components/settings/settings-card";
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
import { Switch } from "@/components/ui/codelit/switch";
import { Textarea } from "@/components/ui/codelit/textarea";
import {
  canAddSnippet,
  draftFromSnippet,
  EMPTY_SNIPPET_DRAFT,
  LOCATION_LABELS,
  LOCATION_OPTIONS,
  SNIPPET_CATEGORY_OPTIONS,
  type SnippetDraft,
  snippetDraftErrors,
  withSnippetRemoved,
  withSnippetSaved,
} from "@/lib/code-snippets";
import {
  bannerCategories,
  bannerServices,
  CATEGORY_LABELS,
  type CookieBannerDraft,
  cookieBannerPatch,
  defaultBannerText,
  draftFromSettings,
  isValidPolicyUrl,
} from "@/lib/cookie-consent";
import { usePlanFeatures } from "@/lib/plan-features";

const EMPTY_BANNER: CookieBannerDraft = {
  enabled: true,
  title: "",
  description: "",
  policyUrl: "",
  categories: {
    preferences: { description: "" },
    analytics: { description: "" },
    marketing: { description: "" },
  },
};

async function readError(response: Response, fallback: string): Promise<never> {
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  throw new Error(body?.message || fallback);
}

function RadioCard({
  name,
  checked,
  onChange,
  title,
  description,
}: {
  name: string;
  checked: boolean;
  onChange: () => void;
  title: string;
  description: string;
}) {
  return (
    <label
      className={`flex cursor-pointer items-start gap-3 rounded-[var(--radius)] border px-3 py-2.5 transition-colors ${
        checked ? "border-primary bg-[var(--primary-soft)]" : "hover:border-input"
      }`}
    >
      <input
        type="radio"
        name={name}
        className="mt-1 accent-[var(--primary)]"
        checked={checked}
        onChange={onChange}
      />
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{description}</span>
      </span>
    </label>
  );
}

function SnippetDialog({
  open,
  editing,
  draft,
  saving,
  onDraftChange,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  editing: boolean;
  draft: SnippetDraft;
  saving: boolean;
  onDraftChange: (draft: SnippetDraft) => void;
  onOpenChange: (open: boolean) => void;
  onSave: () => void;
}) {
  const [showErrors, setShowErrors] = useState(false);
  const errors = snippetDraftErrors(draft);
  const shown = showErrors ? errors : {};

  useEffect(() => {
    if (open) setShowErrors(false);
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (Object.keys(errors).length > 0) {
              setShowErrors(true);
              return;
            }
            onSave();
          }}
        >
          <DialogHeader>
            <DialogTitle>{editing ? "Edit snippet" : "Add snippet"}</DialogTitle>
            <DialogDescription>
              Code added to every page of your website, such as an analytics tag or a
              chat widget.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-5 space-y-5">
            <div className="space-y-1.5">
              <Label htmlFor="code-snippet-name">Name</Label>
              <Input
                id="code-snippet-name"
                value={draft.name}
                placeholder="Google Analytics"
                maxLength={100}
                aria-invalid={Boolean(shown.name)}
                disabled={saving}
                onChange={(event) =>
                  onDraftChange({ ...draft, name: event.target.value })
                }
              />
              <p
                className={`text-xs ${shown.name ? "text-destructive" : "text-muted-foreground"}`}
              >
                {shown.name ??
                  "Visitors see it in the cookie banner as a service that uses cookies."}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="code-snippet-code">Code</Label>
              <Textarea
                id="code-snippet-code"
                rows={8}
                value={draft.code}
                placeholder="<script>…</script>"
                aria-invalid={Boolean(shown.code)}
                disabled={saving}
                spellCheck={false}
                onChange={(event) =>
                  onDraftChange({ ...draft, code: event.target.value })
                }
                className="w-full font-mono text-sm"
              />
              {shown.code ? (
                <p className="text-xs text-destructive">{shown.code}</p>
              ) : null}
            </div>
            <fieldset className="space-y-2" disabled={saving}>
              <legend className="mb-2 text-sm font-medium">Location</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {LOCATION_OPTIONS.map((option) => (
                  <RadioCard
                    key={option.value}
                    name="code-snippet-location"
                    checked={draft.location === option.value}
                    onChange={() => onDraftChange({ ...draft, location: option.value })}
                    title={option.label}
                    description={option.description}
                  />
                ))}
              </div>
            </fieldset>
            <fieldset
              className="space-y-2"
              disabled={saving}
              aria-invalid={Boolean(shown.category)}
            >
              <legend className="mb-1 text-sm font-medium">Cookie category</legend>
              <p className="mb-2 text-xs text-muted-foreground">
                The code waits until a visitor accepts this category. Code that tracks
                visitors or sets non-essential cookies must not be Necessary.
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {SNIPPET_CATEGORY_OPTIONS.map((option) => (
                  <RadioCard
                    key={option.value}
                    name="code-snippet-category"
                    checked={draft.category === option.value}
                    onChange={() => onDraftChange({ ...draft, category: option.value })}
                    title={option.label}
                    description={option.description}
                  />
                ))}
              </div>
              {shown.category ? (
                <p className="text-xs text-destructive">{shown.category}</p>
              ) : null}
            </fieldset>
            <p className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">Advanced:</span> to give
              part of a snippet its own category, tag it with{" "}
              <code className="font-mono">
                &lt;script type="text/plain" data-category="analytics"&gt;
              </code>
              . Tagged code waits for its own category instead of the snippet's.
            </p>
          </div>
          <DialogFooter className="mt-6">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : editing ? "Save snippet" : "Add snippet"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CodeInjectionSettings() {
  const [schoolId, setSchoolId] = useState<string | null>(null);
  const [locale, setLocale] = useState<string | undefined>();
  const [snippets, setSnippets] = useState<CodeSnippet[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [banner, setBanner] = useState<CookieBannerDraft>(EMPTY_BANNER);
  const [savedBanner, setSavedBanner] = useState<CookieBannerDraft>(EMPTY_BANNER);
  const [consent, setConsent] = useState<CookieConsentSettings | null>(null);
  const [savingBanner, setSavingBanner] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<SnippetDraft>(EMPTY_SNIPPET_DRAFT);
  const [savingSnippet, setSavingSnippet] = useState(false);
  const [toDelete, setToDelete] = useState<CodeSnippet | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Without `code_injection` (a trial) the code runs only for the owner.
  const ownerOnly = !usePlanFeatures(schoolId).has("code_injection");

  const pendingBanner = cookieBannerPatch(savedBanner, banner);
  const policyUrlValid = isValidPolicyUrl(banner.policyUrl);
  const listed = bannerCategories(snippets);
  const services = bannerServices(snippets);
  const canAdd = canAddSnippet(snippets);
  const defaults = defaultBannerText(locale);

  useEffect(() => {
    let active = true;
    void fetch("/api/v1/schools", { credentials: "include", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { items: [] }))
      .then(
        (body: {
          items?: Array<{ id: string; selected?: boolean; locale?: string }>;
        }) => {
          const selected = body.items?.find((item) => item.selected) ?? body.items?.[0];
          if (!active || !selected) return;
          setSchoolId(selected.id);
          setLocale(selected.locale);
        },
      )
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  function applyBanner(next: CookieConsentSettings) {
    setConsent(next);
    const nextDraft = draftFromSettings(next);
    setBanner(nextDraft);
    setSavedBanner(nextDraft);
  }

  useEffect(() => {
    if (!schoolId) return;
    let active = true;
    const init = {
      credentials: "include",
      cache: "no-store",
      headers: { "x-school-id": schoolId },
    } as const;
    void Promise.all([
      fetch("/api/v1/school/code-injection", init).then((r) =>
        r.ok ? r.json() : null,
      ),
      fetch("/api/v1/school/cookie-consent", init).then((r) =>
        r.ok ? r.json() : null,
      ),
    ])
      .then(
        ([codeBody, consentBody]: [
          { codeSnippets?: CodeSnippet[] } | null,
          CookieConsentSettings | null,
        ]) => {
          if (!active) return;
          if (codeBody) setSnippets(codeBody.codeSnippets ?? []);
          if (consentBody) {
            setConsent(consentBody);
            const draft = draftFromSettings(consentBody);
            setBanner(draft);
            setSavedBanner(draft);
          }
          setLoaded(true);
        },
      )
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [schoolId]);

  /** Saves the whole list. The banner's revision can change with it; its
   * unsaved text edits are kept. */
  async function persistSnippets(
    next: CodeSnippetInput[],
    messages: { success: string; failure: string },
  ): Promise<boolean> {
    if (!schoolId) return false;
    try {
      const response = await fetch("/api/v1/school/code-injection", {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json", "x-school-id": schoolId },
        body: JSON.stringify({ codeSnippets: next }),
      });
      if (!response.ok) await readError(response, messages.failure);
      const body = (await response.json()) as { codeSnippets: CodeSnippet[] };
      setSnippets(body.codeSnippets);
      toast.success(messages.success);
      void fetch("/api/v1/school/cookie-consent", {
        credentials: "include",
        cache: "no-store",
        headers: { "x-school-id": schoolId },
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((settings: CookieConsentSettings | null) => {
          if (settings) setConsent(settings);
        })
        .catch(() => {});
      return true;
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : messages.failure);
      return false;
    }
  }

  function openAdd() {
    setEditingId(null);
    setDraft(EMPTY_SNIPPET_DRAFT);
    setDialogOpen(true);
  }

  function openEdit(snippet: CodeSnippet) {
    setEditingId(snippet.id);
    setDraft(draftFromSnippet(snippet));
    setDialogOpen(true);
  }

  async function saveSnippet() {
    const next = withSnippetSaved(snippets, draft, editingId);
    if (!next || savingSnippet) return;
    setSavingSnippet(true);
    const saved = await persistSnippets(next, {
      success: editingId ? "Snippet saved." : "Snippet added.",
      failure: "Unable to save the snippet.",
    });
    setSavingSnippet(false);
    if (saved) setDialogOpen(false);
  }

  async function deleteSnippet() {
    if (!toDelete || deleting) return;
    setDeleting(true);
    const deleted = await persistSnippets(withSnippetRemoved(snippets, toDelete.id), {
      success: "Snippet deleted.",
      failure: "Unable to delete the snippet.",
    });
    setDeleting(false);
    if (deleted) setToDelete(null);
  }

  async function saveBanner(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!schoolId || savingBanner || !pendingBanner || !policyUrlValid) return;
    setSavingBanner(true);
    try {
      const response = await fetch("/api/v1/school/cookie-consent", {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json", "x-school-id": schoolId },
        body: JSON.stringify(pendingBanner),
      });
      if (!response.ok) await readError(response, "Unable to save the cookie banner.");
      applyBanner((await response.json()) as CookieConsentSettings);
      toast.success("Cookie banner saved.");
    } catch (caught) {
      toast.error(
        caught instanceof Error ? caught.message : "Unable to save the cookie banner.",
      );
    } finally {
      setSavingBanner(false);
    }
  }

  const setCategoryDescription = (id: OptionalCookieCategory, value: string) =>
    setBanner((current) => ({
      ...current,
      categories: { ...current.categories, [id]: { description: value } },
    }));

  const addButton = (
    <Button type="button" onClick={openAdd} disabled={!schoolId || !canAdd}>
      <Plus className="size-4" />
      Add snippet
    </Button>
  );

  return (
    <div className="w-full space-y-6">
      <SettingsCard
        icon={<Code className="size-4 text-muted-foreground" />}
        title="Code snippets"
        description="Added to every page of your website, in this order."
        action={snippets.length > 0 ? addButton : null}
      >
        <div className="space-y-4">
          {ownerOnly ? (
            <p className="text-sm text-muted-foreground">
              During your free trial, this code runs only for you, the owner, when you're
              signed in to your site. It goes live for everyone with a paid plan.
            </p>
          ) : null}
          {loaded && snippets.length === 0 ? (
            <EmptyState
              icon={Code}
              title="No code snippets yet"
              description="Add code such as an analytics tag, an ad pixel or a chat widget. Each snippet waits for its cookie category, so it runs only once a visitor agrees."
              action={addButton}
            />
          ) : null}
          {snippets.length > 0 ? (
            <ul
              className="divide-y rounded-[var(--radius)] border"
              aria-label="Code snippets"
            >
              {snippets.map((snippet) => (
                <li
                  key={snippet.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium">{snippet.name}</span>
                    <Badge variant="neutral">{LOCATION_LABELS[snippet.location]}</Badge>
                    <span className="text-xs text-muted-foreground">
                      {CATEGORY_LABELS[snippet.category]}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => openEdit(snippet)}
                      aria-label={`Edit ${snippet.name}`}
                    >
                      <Pencil className="size-3.5" />
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setToDelete(snippet)}
                      aria-label={`Delete ${snippet.name}`}
                    >
                      <Trash2 className="size-3.5" />
                      Delete
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          {canAdd ? null : (
            <p className="text-xs text-muted-foreground">
              You can add up to 30 snippets. Delete one to add another.
            </p>
          )}
        </div>
      </SettingsCard>

      <SettingsCard
        icon={<Cookie className="size-4 text-muted-foreground" />}
        title="Cookie banner"
        description="Asks visitors before your snippets run. It shows only when a snippet needs consent."
      >
        <form className="space-y-6" onSubmit={(event) => void saveBanner(event)}>
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Label htmlFor="cookie-consent-enabled">Ask visitors for consent</Label>
              <p className="text-sm text-muted-foreground">
                Code waits until a visitor accepts its category.
              </p>
            </div>
            <Switch
              id="cookie-consent-enabled"
              checked={banner.enabled}
              onCheckedChange={(enabled) => setBanner({ ...banner, enabled })}
            />
          </div>
          {banner.enabled ? null : (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <p>
                All of your code runs as soon as a page loads, without asking. If your
                site has visitors from the EU or the UK, you are responsible for getting
                their consent another way.
              </p>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="cookie-banner-title">Title</Label>
            <Input
              id="cookie-banner-title"
              value={banner.title}
              placeholder={defaults.title}
              maxLength={200}
              onChange={(event) => setBanner({ ...banner, title: event.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cookie-banner-description">Description</Label>
            <Textarea
              id="cookie-banner-description"
              rows={3}
              value={banner.description}
              placeholder={defaults.description}
              maxLength={2000}
              onChange={(event) =>
                setBanner({ ...banner, description: event.target.value })
              }
            />
            <p className="text-xs text-muted-foreground">
              Leave a field empty to use the default text, in your site's language.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cookie-banner-policy">Privacy policy link</Label>
            <Input
              id="cookie-banner-policy"
              value={banner.policyUrl}
              placeholder={consent?.defaultPolicyUrl ?? "/privacy"}
              aria-invalid={!policyUrlValid}
              onChange={(event) =>
                setBanner({ ...banner, policyUrl: event.target.value })
              }
            />
            <p
              className={`text-xs ${policyUrlValid ? "text-muted-foreground" : "text-destructive"}`}
            >
              {policyUrlValid
                ? consent?.defaultPolicyUrl
                  ? "Empty links your Privacy policy page."
                  : "Empty links your Privacy policy page once you publish it."
                : "Use a path on your site (like /privacy) or an http(s) link."}
            </p>
          </div>
          <div className="space-y-4">
            <div>
              <p className="text-sm font-medium">Categories</p>
              <p className="text-sm text-muted-foreground">
                {listed.length > 0
                  ? "What visitors read about each category your snippets use."
                  : "None of your snippets use a category that needs consent yet, so no banner shows."}
              </p>
            </div>
            {listed.map((id) => (
              <fieldset key={id} className="space-y-3 rounded-md border p-4">
                <legend className="px-1 text-sm font-medium">
                  {CATEGORY_LABELS[id]}
                </legend>
                <div className="space-y-1.5">
                  <Label htmlFor={`cookie-category-${id}-description`}>Description</Label>
                  <Textarea
                    id={`cookie-category-${id}-description`}
                    rows={2}
                    value={banner.categories[id].description}
                    placeholder={defaults.categories[id]}
                    maxLength={1000}
                    onChange={(event) => setCategoryDescription(id, event.target.value)}
                  />
                </div>
                <p
                  className="text-xs text-muted-foreground"
                  data-testid={`cookie-category-${id}-services`}
                >
                  {services[id] ? (
                    <>
                      <span className="font-medium text-foreground">Services used:</span>{" "}
                      {services[id]}, from your snippets.
                    </>
                  ) : (
                    "Services used: none listed. Only tagged code in your snippets uses this category."
                  )}
                </p>
              </fieldset>
            ))}
          </div>
          <Button
            type="submit"
            disabled={!schoolId || savingBanner || !pendingBanner || !policyUrlValid}
          >
            {savingBanner ? "Saving…" : "Save banner"}
          </Button>
        </form>
      </SettingsCard>

      <SnippetDialog
        open={dialogOpen}
        editing={editingId !== null}
        draft={draft}
        saving={savingSnippet}
        onDraftChange={setDraft}
        onOpenChange={setDialogOpen}
        onSave={() => void saveSnippet()}
      />
      <Dialog
        open={toDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setToDelete(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete snippet?</DialogTitle>
            <DialogDescription>
              {toDelete?.name} will be removed from every page of your website.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setToDelete(null)}
              disabled={deleting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void deleteSnippet()}
              disabled={deleting}
            >
              {deleting ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
