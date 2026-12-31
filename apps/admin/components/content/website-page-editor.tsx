"use client";

import { isCodeEmbed } from "@courselit/api-contract/page-blocks";
import {
  BANNER_BLOCK,
  type CourseLitCommunityPreview,
  type CourseLitHomeOffer,
  type CourseLitProductPreview,
  offerSalesPageBlocks,
  PRODUCT_CURRICULUM_BLOCK,
  registerCourseLitBlocks,
} from "@courselit/page-blocks";
import {
  withoutDefaultCopyright,
  withSchoolCopyright,
} from "@courselit/page-blocks/copyright";
import { courseLitBlockStarterSettings } from "@courselit/page-blocks/starter";
import { COURSELIT_SYSTEM_THEMES } from "@courselit/page-blocks/theme";
import { MediaUploaderProvider } from "@frontlit/media-uploader";
import { PageBuilder, type PageBuilderState } from "@frontlit/page-builder/builder";
import type { PageBuilderLinkProps } from "@frontlit/page-builder/components";
import type {
  Theme as BuilderTheme,
  WidgetInstance,
} from "@frontlit/page-builder/models";
import { ArrowLeft, Save } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AuthGate } from "@/components/auth-gate";
import { ConflictBar } from "@/components/content/conflict-bar";
import { SaveErrorBar } from "@/components/content/save-error-bar";
import { useSetBreadcrumb } from "@/components/layout/breadcrumb-context";
import { LearnerIntlPreview } from "@/components/learner-intl-preview";
import { CourseLitLoading } from "@/components/loading";
import { useUnsavedChangesWarning } from "@/components/mails/unsaved-changes";
import { Button } from "@/components/ui/codelit/button";
import { Input } from "@/components/ui/codelit/input";
import { Label } from "@/components/ui/codelit/label";
import { useCourseLitMediaUploader } from "@/lib/course-media-uploader";
import { loadHomeOffers } from "@/lib/home-offers";
import { usePlanFeatures } from "@/lib/plan-features";
import { loadSelectedSchool } from "@/lib/school-api";
import { useDraftSaves } from "@/lib/use-draft-saves";
import {
  contentStatusLabel,
  PAGE_CONFLICT_MESSAGE,
  resolveEditorRedirect,
  type WebsitePage,
  type WebsiteSettings,
  type WebsiteTheme,
  type WebsiteWidget,
  websiteRequest,
} from "@/lib/website-content";
import {
  persistCustomThemes,
  resolveEditorTheme,
  themeSnapshot,
} from "@/lib/website-theme";

registerCourseLitBlocks();

type ProductPreview = CourseLitProductPreview & { privacy?: "public" | "unlisted" };

/** A site link in the editor: clicking it selects its block, it never opens. */
function InertSiteLink({
  href,
  children,
  style,
  className,
  onClick,
}: PageBuilderLinkProps) {
  return (
    <a
      data-inert-link
      href={href}
      style={style}
      className={className}
      onClick={(event) => {
        event.preventDefault();
        onClick?.(event);
      }}
    >
      {children}
    </a>
  );
}

function normalizeSalesLayout(
  layout: WidgetInstance[] | null | undefined,
  resourceType: "product" | "community" | null,
  productKind: "course" | "download" | null,
): WidgetInstance[] {
  const safeLayout = Array.isArray(layout) ? layout : [];
  if (!resourceType) return safeLayout;
  const normalized = safeLayout.map((instance) => {
    const isLegacySalesSlot =
      instance.name === "data-slot" &&
      instance.settings?.slot === "courselit.sales-page-content";
    const isLegacySalesBanner = [
      "banner",
      "courselit-product-banner",
      "courselit-community-banner",
    ].includes(instance.name);
    if (!isLegacySalesSlot && !isLegacySalesBanner) return instance;
    const legacyTextPosition = instance.settings?.alignment;
    const legacyTextAlignment = instance.settings?.textAlignment;
    return {
      ...instance,
      name: BANNER_BLOCK,
      settings: {
        ...instance.settings,
        ...(typeof legacyTextPosition === "string" &&
        ["left", "right", "top", "bottom"].includes(legacyTextPosition) &&
        instance.settings?.textPosition === undefined
          ? { textPosition: legacyTextPosition }
          : {}),
        ...(typeof legacyTextAlignment === "string" &&
        ["left", "center", "right"].includes(legacyTextAlignment)
          ? { textAlignment: legacyTextAlignment }
          : {}),
        ...(isLegacySalesSlot ? { textPosition: "left", textAlignment: "left" } : {}),
      },
    };
  });

  if (
    resourceType === "product" &&
    productKind === "course" &&
    !normalized.some((instance) => instance.name === PRODUCT_CURRICULUM_BLOCK)
  ) {
    const footerIndex = normalized.findIndex((instance) => instance.name === "footer");
    const curriculum: WidgetInstance = {
      widgetId: "courselit-sales-curriculum",
      name: PRODUCT_CURRICULUM_BLOCK,
      deletable: false,
      moveable: true,
      shared: false,
      settings: {
        title: "Curriculum",
        headerAlignment: "center",
        openByDefault: false,
      },
    };
    if (footerIndex === -1) return [...normalized, curriculum];
    return [
      ...normalized.slice(0, footerIndex),
      curriculum,
      ...normalized.slice(footerIndex),
    ];
  }
  return normalized;
}

/**
 * The page builder reports an edit half a second after it is made and has no way
 * to ask for it sooner, so an edit made just before a click arrives after it.
 */
const BUILDER_REPORT_DELAY_MS = 600;

function lastBuilderEdit(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, BUILDER_REPORT_DELAY_MS));
}

export function WebsitePageEditor({ pageId }: { pageId: string }) {
  const searchParams = useSearchParams();
  const redirectTo = resolveEditorRedirect(
    searchParams.get("redirectTo"),
    "/website/pages",
  );
  const requestedSalesResourceType = searchParams.get("resourceType");
  const requestedSalesResourceId = searchParams.get("resourceId");
  const [page, setPage] = useState<WebsitePage | null>(null);
  const [slug, setSlug] = useState("");
  const [loading, setLoading] = useState(true);
  const [savingSlug, setSavingSlug] = useState(false);
  // The builder's state as one part: a newer edit replaces one that failed.
  // Saves run one at a time, in order. Overlapping requests could land out of
  // order on a slow connection and leave an older theme or layout saved.
  const {
    saves,
    saving: savingState,
    unsaved,
    conflict,
    errors: saveErrors,
  } = useDraftSaves((_part, value, expectedContentVersion) =>
    saveState(value as PageBuilderState, expectedContentVersion),
  );
  const saving = savingSlug || savingState;
  useUnsavedChangesWarning(Object.keys(saveErrors).length > 0, saves.flush);
  const [publishing, setPublishing] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [initialTheme, setInitialTheme] = useState<BuilderTheme | undefined>(undefined);
  const [customThemes, setCustomThemes] = useState<BuilderTheme[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [salesPreview, setSalesPreview] = useState<
    | { resourceType: "product"; resource: ProductPreview }
    | { resourceType: "community"; resource: CourseLitCommunityPreview }
    | null
  >(null);
  const [siteBranding, setSiteBranding] = useState<{
    title: string | null;
    subtitle: string | null;
    logoUrl: string;
    logoAlt: string;
  }>({
    title: null,
    subtitle: null,
    logoUrl: "/icon.svg",
    logoAlt: "CourseLit",
  });
  const salesResourceType =
    requestedSalesResourceType === "product" ||
    requestedSalesResourceType === "community"
      ? requestedSalesResourceType
      : (page?.salesResourceType ?? null);
  // While rendering, because the page builder below reads it as it mounts.
  offerSalesPageBlocks(salesResourceType);
  const salesResourceId = requestedSalesResourceId ?? page?.salesResourceId ?? null;
  const themeAliasesRef = useRef(new Map<string, string>());
  const knownThemeIdsRef = useRef(new Set<string>());
  const themeSnapshotsRef = useRef(new Map<string, string>());
  const appliedThemeIdRef = useRef<string | null>(null);
  const appliedThemeSnapshotRef = useRef<string | null>(null);

  // Blocks with images (hero, media, grid…) upload through this school's media
  // library.
  const [schoolId, setSchoolId] = useState("");
  // Blocks preview in the school's learner language, as on the live site.
  const [schoolLocale, setSchoolLocale] = useState<string | undefined>();
  const mediaAdapters = useCourseLitMediaUploader({
    schoolId,
    purpose: "website_page",
    accessPolicy: "public",
  });
  useEffect(() => {
    let active = true;
    void loadSelectedSchool<{ id: string; locale?: string }>()
      .then((selected) => {
        if (!active) return;
        setSchoolLocale(selected.locale);
        setSchoolId(selected.id);
      })
      .catch((caught: unknown) => {
        if (!active) return;
        setError(caught instanceof Error ? caught.message : "Unable to load page.");
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // The homepage's blocks show the school's offers, as on the live site.
  const isHomepage = page?.slug === "";
  const [homeOffers, setHomeOffers] = useState<CourseLitHomeOffer[] | null>(null);
  useEffect(() => {
    if (!isHomepage || !schoolId) return;
    let active = true;
    void loadHomeOffers(schoolId).then((offers) => {
      if (active) setHomeOffers(offers);
    });
    return () => {
      active = false;
    };
  }, [isHomepage, schoolId]);

  useSetBreadcrumb([
    { label: "Pages", href: redirectTo },
    { label: page?.name ?? "Edit page" },
  ]);

  useEffect(() => {
    if (!schoolId) return;
    let active = true;
    saves.reset();
    setLoading(true);
    void Promise.all([
      websiteRequest<WebsitePage>(
        schoolId,
        `/api/v1/school/website/pages/${encodeURIComponent(pageId)}`,
      ),
      websiteRequest<{ items: WebsiteTheme[] }>(
        schoolId,
        "/api/v1/school/website/branding/themes",
      ),
      websiteRequest<WebsiteSettings>(schoolId, "/api/v1/school/website/branding"),
    ])
      .then(([loaded, savedThemes, settings]) => {
        if (!active) return;
        const mappedThemes = savedThemes.items.map(
          (theme): BuilderTheme => ({
            id: theme.themeId,
            name: theme.name,
            theme: theme.style as unknown as BuilderTheme["theme"],
          }),
        );
        themeAliasesRef.current = new Map();
        knownThemeIdsRef.current = new Set(
          savedThemes.items.map((theme) => theme.themeId),
        );
        themeSnapshotsRef.current = new Map(
          mappedThemes.map((theme) => [theme.id, themeSnapshot(theme)]),
        );
        const activeThemeId = settings.themeId ?? "classic";
        const activeTheme = resolveEditorTheme(activeThemeId, savedThemes.items);
        appliedThemeIdRef.current = activeThemeId;
        appliedThemeSnapshotRef.current = activeTheme
          ? themeSnapshot(activeTheme)
          : null;
        const logoUrl =
          typeof settings.logo?.url === "string" && settings.logo.url.trim()
            ? settings.logo.url.trim()
            : "/icon.svg";
        const logoAlt = settings.logo?.alt?.trim() || "CourseLit";
        setSiteBranding({
          title: settings.title,
          subtitle: settings.subtitle,
          logoUrl,
          logoAlt,
        });
        setInitialTheme(activeTheme);
        setCustomThemes(mappedThemes);
        saves.reset(loaded.contentVersion);
        setPage(loaded);
        setSlug(loaded.slug);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (active) {
          setError(caught instanceof Error ? caught.message : "Unable to load page.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [pageId, saves, schoolId]);

  useEffect(() => {
    if (!schoolId || !salesResourceType || !salesResourceId) {
      setSalesPreview(null);
      return;
    }
    let active = true;
    const loadPlans = (path: string) =>
      websiteRequest<{ items: CourseLitProductPreview["plans"] }>(schoolId, path)
        // Admin plan routes include archived plans; the preview mirrors the
        // storefront, which only offers active ones.
        .then((response) =>
          (response.items ?? []).filter(
            (plan) => (plan as { status?: string }).status !== "archived",
          ),
        )
        .catch(() => []);
    const loadProduct = (id: string) =>
      Promise.all([
        websiteRequest<ProductPreview>(
          schoolId,
          `/api/v1/products/${encodeURIComponent(id)}`,
        ),
        loadPlans(`/api/v1/products/${encodeURIComponent(id)}/plans`),
      ]).then(([product, plans]) => ({
        resourceType: "product" as const,
        resource: { ...product, plans },
      }));
    const loadCommunity = (id: string) =>
      Promise.all([
        websiteRequest<CourseLitCommunityPreview>(
          schoolId,
          `/api/v1/communities/${encodeURIComponent(id)}`,
        ),
        loadPlans(`/api/v1/communities/${encodeURIComponent(id)}/plans`),
      ]).then(([community, plans]) => ({
        resourceType: "community" as const,
        resource: { ...community, plans },
      }));
    const load =
      salesResourceType === "product"
        ? loadProduct(salesResourceId)
        : loadCommunity(salesResourceId);
    void load
      .then((preview) => {
        if (active) setSalesPreview(preview);
      })
      .catch(() => {
        if (active) setSalesPreview(null);
      });
    return () => {
      active = false;
    };
  }, [salesResourceId, salesResourceType, schoolId]);

  async function saveState(
    state: PageBuilderState,
    expectedContentVersion: number | undefined,
  ): Promise<WebsitePage> {
    await persistCustomThemes(state.customThemes, {
      aliases: themeAliasesRef.current,
      knownIds: knownThemeIdsRef.current,
      snapshots: themeSnapshotsRef.current,
      create: (input) =>
        websiteRequest<WebsiteTheme>(
          schoolId,
          "/api/v1/school/website/branding/themes",
          {
            method: "POST",
            body: JSON.stringify(input),
          },
        ),
      update: (themeId, patch) =>
        websiteRequest<WebsiteTheme>(
          schoolId,
          `/api/v1/school/website/branding/themes/${encodeURIComponent(themeId)}`,
          { method: "PATCH", body: JSON.stringify(patch) },
        ),
    });
    const selectedThemeId =
      themeAliasesRef.current.get(state.theme.id) ?? state.theme.id;
    const selectedThemeSnapshot = themeSnapshot(state.theme);
    if (
      appliedThemeIdRef.current !== selectedThemeId ||
      appliedThemeSnapshotRef.current !== selectedThemeSnapshot
    ) {
      await websiteRequest<WebsiteSettings>(
        schoolId,
        "/api/v1/school/website/branding",
        {
          method: "PATCH",
          body: JSON.stringify({ themeId: selectedThemeId }),
        },
      );
      appliedThemeIdRef.current = selectedThemeId;
      appliedThemeSnapshotRef.current = selectedThemeSnapshot;
    }

    const pagePatch: {
      layout: WebsiteWidget[];
      title?: string;
      description?: string;
      socialImage?: PageBuilderState["seo"]["socialImage"];
      robotsAllowed?: boolean;
    } = {
      layout: withoutDefaultCopyright(
        state.layout,
        siteBranding.title,
      ) as WebsiteWidget[],
    };
    if (state.seo.title != null) pagePatch.title = state.seo.title;
    if (state.seo.description != null) pagePatch.description = state.seo.description;
    if (state.seo.socialImage !== undefined) {
      pagePatch.socialImage = state.seo.socialImage;
    }
    if (state.seo.robotsAllowed != null) {
      pagePatch.robotsAllowed = state.seo.robotsAllowed;
    }
    const updated = await websiteRequest<WebsitePage>(
      schoolId,
      `/api/v1/school/website/pages/${encodeURIComponent(pageId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ ...pagePatch, expectedContentVersion }),
      },
    );
    setPage(updated);
    setNotice("Draft saved.");
    return updated;
  }

  async function handleSlugSave() {
    const nextSlug = slug.trim().replace(/^\/+|\/+$/g, "");
    if (!nextSlug || nextSlug === page?.slug) return;
    setSavingSlug(true);
    setError(null);
    try {
      // The address isn't part of the draft: it neither needs the version nor
      // moves the one the next autosave is based on.
      const updated = await websiteRequest<WebsitePage>(
        schoolId,
        `/api/v1/school/website/pages/${encodeURIComponent(pageId)}`,
        { method: "PATCH", body: JSON.stringify({ slug: nextSlug }) },
      );
      setPage(updated);
      setSlug(updated.slug);
      setNotice("Draft saved.");
    } catch (caught: unknown) {
      setSlug(page?.slug ?? "");
      setError(caught instanceof Error ? caught.message : "Unable to save page URL.");
    } finally {
      setSavingSlug(false);
    }
  }

  async function handlePublish() {
    setPublishing(true);
    setError(null);
    setNotice(null);
    try {
      await lastBuilderEdit();
      const published = await saves.publish((expectedContentVersion) =>
        websiteRequest<WebsitePage>(
          schoolId,
          `/api/v1/school/website/pages/${encodeURIComponent(pageId)}/publish`,
          { method: "POST", body: JSON.stringify({ expectedContentVersion }) },
        ),
      );
      // The save error says why; publishing now would leave these edits out.
      if (!published) return;
      setPage(published);
      setNotice("Page published.");
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : "Unable to publish page.");
    } finally {
      setPublishing(false);
    }
  }

  async function handleDiscard() {
    setPublishing(true);
    setError(null);
    setNotice(null);
    try {
      await lastBuilderEdit();
      // A save in flight lands first, so it can't recreate the draft.
      const reverted = await saves.discard((expectedContentVersion) =>
        websiteRequest<WebsitePage>(
          schoolId,
          `/api/v1/school/website/pages/${encodeURIComponent(pageId)}/discard-draft`,
          { method: "POST", body: JSON.stringify({ expectedContentVersion }) },
        ),
      );
      if (!reverted) return;
      setPage(reverted);
      setSlug(reverted.slug);
      setResetKey((key) => key + 1);
      setNotice("Unpublished changes discarded.");
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : "Unable to discard changes.");
    } finally {
      setPublishing(false);
    }
  }

  // The shared header/footer go live with any page's publish, so their
  // pending edits make this page publishable too.
  const hasDraftChanges =
    page?.status !== "published" || Boolean(page?.sharedWidgetsHaveChanges);

  // Without `code_injection` (a trial) the public site leaves these blocks out.
  const hiddenCodeEmbeds =
    !usePlanFeatures(schoolId).has("code_injection") &&
    Boolean((page?.draftLayout ?? page?.layout)?.some(isCodeEmbed));

  return (
    <AuthGate>
      <div
        data-full-screen-editor
        className="flex h-dvh min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background"
      >
        <header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-card px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <Button asChild variant="ghost" size="sm">
              <Link href={redirectTo}>
                <ArrowLeft className="size-4" />
                Pages
              </Link>
            </Button>
            <span aria-hidden className="h-7 w-px bg-border" />
            <h1 className="truncate text-sm font-semibold">
              {page?.name ?? "Edit page"}
            </h1>
          </div>
          {page ? (
            <div className="flex flex-wrap items-center gap-2">
              <div className="hidden items-center gap-2 lg:flex">
                <Label htmlFor="website-page-slug" className="sr-only">
                  Page URL
                </Label>
                <span className="text-sm text-muted-foreground">/</span>
                <Input
                  id="website-page-slug"
                  value={slug}
                  onChange={(event) => setSlug(event.target.value)}
                  onBlur={() => void handleSlugSave()}
                  disabled={!page.deletable || saving || publishing || conflict}
                  className="h-8 w-44"
                />
              </div>
              <span className="rounded-md border px-2 py-1 text-xs text-muted-foreground">
                {contentStatusLabel(page.status)}
              </span>
              {page.sharedWidgetsHaveChanges ? (
                <span
                  className="rounded-md bg-[var(--warning-soft)] px-2 py-1 text-xs text-[var(--warning)]"
                  title="The header or footer has unpublished edits. They are shared by every page, so publishing any page takes them live."
                  data-testid="shared-changes-badge"
                >
                  Header/footer changes
                </span>
              ) : null}
              <span className="text-xs text-muted-foreground" aria-live="polite">
                {saving
                  ? "Saving…"
                  : conflict
                    ? "Changed elsewhere"
                    : unsaved
                      ? "Not saved"
                      : (notice ?? "")}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleDiscard()}
                disabled={publishing || saving || conflict || !hasDraftChanges}
              >
                Discard changes
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => void handlePublish()}
                disabled={
                  publishing || saving || conflict || !(hasDraftChanges || unsaved)
                }
              >
                <Save className="size-4" />
                {publishing ? "Publishing…" : "Publish changes"}
              </Button>
            </div>
          ) : null}
        </header>

        {loading || error ? (
          <div className="shrink-0 px-4 py-3">
            {loading ? (
              <CourseLitLoading label="Loading page…" className="justify-start" />
            ) : null}
            {error ? (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        ) : null}
        {conflict ? <ConflictBar message={PAGE_CONFLICT_MESSAGE} /> : null}
        <SaveErrorBar
          errors={saveErrors}
          saving={saving}
          onRetry={() => void saves.flush()}
        />
        {hiddenCodeEmbeds ? (
          <p
            className="shrink-0 border-b px-4 py-2 text-sm text-muted-foreground"
            role="status"
          >
            During your free trial, HTML and script embeds show only here in the editor.
            They go live for everyone with a paid plan.
          </p>
        ) : null}
        {salesPreview?.resourceType === "product" &&
        salesPreview.resource.privacy === "unlisted" ? (
          <p
            className="shrink-0 border-b px-4 py-2 text-sm text-muted-foreground"
            role="status"
          >
            Search engines are told not to list this page while the product is set to
            “Only people with the link”, whatever its SEO settings say.
          </p>
        ) : null}
        {page && schoolId ? (
          <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
            <MediaUploaderProvider {...mediaAdapters}>
              <LearnerIntlPreview locale={schoolLocale}>
                <PageBuilder
                  key={`${resetKey}-${salesPreview ? `ready-${salesPreview.resourceType}-${salesPreview.resourceType === "product" ? salesPreview.resource.kind : "community"}` : `pending-${salesResourceType ?? "none"}`}`}
                  initialLayout={withSchoolCopyright(
                    normalizeSalesLayout(
                      page.draftLayout ?? page.layout,
                      salesPreview?.resourceType ?? salesResourceType,
                      page.salesResourceKind ??
                        (salesPreview?.resourceType === "product"
                          ? salesPreview.resource.kind
                          : null),
                    ),
                    siteBranding.title,
                  )}
                  initialTheme={initialTheme}
                  themes={{
                    system: COURSELIT_SYSTEM_THEMES,
                    custom: customThemes ?? [],
                  }}
                  pageData={{
                    pageType: "custom",
                    siteTitle: siteBranding.title,
                    siteSubtitle: siteBranding.subtitle,
                    siteLogoUrl: siteBranding.logoUrl,
                    siteLogoAlt: siteBranding.logoAlt,
                    ...(isHomepage && homeOffers
                      ? { courseLitHome: { offers: homeOffers } }
                      : {}),
                    ...(salesPreview
                      ? {
                          courseLitSalesData: {
                            resourceType: salesPreview.resourceType,
                            ...(salesPreview.resourceType === "product"
                              ? { product: salesPreview.resource }
                              : { community: salesPreview.resource }),
                          },
                        }
                      : {}),
                  }}
                  initialSeo={{
                    title: page.draftTitle ?? undefined,
                    description: page.draftDescription ?? undefined,
                    socialImage:
                      page.draftSocialImage as unknown as PageBuilderState["seo"]["socialImage"],
                    robotsAllowed: page.draftRobotsAllowed ?? undefined,
                  }}
                  blockStarterSettings={courseLitBlockStarterSettings()}
                  allowThemeEditing
                  linkComponent={InertSiteLink}
                  onChange={(state) => saves.save("page", state)}
                />
              </LearnerIntlPreview>
            </MediaUploaderProvider>
          </div>
        ) : null}
      </div>
    </AuthGate>
  );
}
