"use client";

import { goLiveErrorMessage } from "@/lib/go-live-errors";
import { privateImageErrorMessage } from "@/lib/private-image";
import { orderBumpErrorMessage } from "@/lib/order-bump";
import {
  BarChart3,
  ExternalLink,
  CalendarClock,
  Flag,
  LayoutGrid,
  MoreHorizontal,
  Settings,
  Users,
} from "lucide-react";
import { PlatformTabNav } from "@courselit/components-library";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AuthGate } from "@/components/auth-gate";
import { DocsResources } from "@/components/docs-resources";
import { useSetBreadcrumb } from "@/components/layout/breadcrumb-context";
import { CourseLitLoading, InlineLoadingScope } from "@/components/loading";
import { PermissionMessage } from "@/components/permission-message";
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
import { truncateText } from "@/lib/truncate";
import { hasSchoolPermission, missingCommunityPermission } from "@/lib/school-permissions";
import { storefrontUrl } from "@/lib/storefront-url";
import { CommunityAnalytics } from "./community-analytics";
import { CommunityDetails } from "./community-details";
import { CommunityMembers } from "./community-members";
import { CommunityPosts } from "./community-posts";
import { draftErrorMessage } from "@/lib/community-post-drafts";
import { CommunityReports } from "./community-reports";
import { CommunitySpaces } from "./community-spaces";
import { CommunityNotSetUp, CommunitySetup } from "./community-setup";
import { isCommunitySetUp } from "@/lib/community-setup";
import {
  type Community,
  communityPagePath,
  errorMessage,
  type SalesPage,
  type School,
  StatusBadge,
  type StorefrontPlan,
} from "./community-shared";
import { inviteErrorMessage } from "@/lib/invite-errors";
import { planPriceErrorMessage } from "@/lib/plan-price";
import { trialErrorMessage } from "@/lib/plan-trial";

export type CommunityManageSection =
  | "details"
  | "setup"
  | "memberships"
  | "spaces"
  | "posts"
  | "reports"
  | "analytics";

type ApiError = { message?: string; details?: { reason?: string; message?: string } };

function communityApiErrorMessage(error: ApiError | null, fallback: string) {
  if (error?.details?.reason === "community_requires_default_payment_plan") {
    return "Add a plan and star the one to show first before going live.";
  }
  if (error?.details?.reason === "community_offline") {
    return "Make the community live before inviting people.";
  }
  if (error?.details?.reason === "refund_failed") {
    return "The payment provider couldn't refund this payment, so the request is still waiting. Try again, or check your payment settings.";
  }
  const privateImage = privateImageErrorMessage(error?.details?.reason);
  if (privateImage) return privateImage;
  const goLive = goLiveErrorMessage(error?.details?.reason);
  if (goLive) return goLive;
  const orderBump = orderBumpErrorMessage(error?.details?.reason);
  if (orderBump) return orderBump;
  const draft = draftErrorMessage(error?.details?.reason);
  if (draft) return draft;
  const trial = trialErrorMessage(error?.details);
  if (trial) return trial;
  const price = planPriceErrorMessage(error?.details);
  if (price) return price;
  return inviteErrorMessage(error, fallback);
}

/**
 * "3", or "10+" when there are more pending items than one page. The member
 * list's first page carries exact counts, which win when present.
 */
function pendingLabel(body: {
  items?: unknown[];
  nextCursor?: string | null;
  statusCounts?: { pending?: number };
}) {
  const exact = body.statusCounts?.pending;
  if (typeof exact === "number") return exact > 0 ? exact.toLocaleString() : null;
  const count = body.items?.length ?? 0;
  if (count === 0) return null;
  return body.nextCursor ? `${count}+` : String(count);
}

const SECTION_LABELS: Record<CommunityManageSection, string | null> = {
  details: null,
  setup: "Set up",
  memberships: "Members",
  spaces: "Spaces",
  posts: "Posts",
  reports: "Reports",
  analytics: "Analytics",
};

function sectionFor(pathname: string): CommunityManageSection {
  if (pathname.startsWith("/community/setup")) return "setup";
  if (pathname.startsWith("/community/memberships")) return "memberships";
  if (pathname.startsWith("/community/spaces")) return "spaces";
  if (pathname.startsWith("/community/posts")) return "posts";
  if (pathname.startsWith("/community/reports")) return "reports";
  if (pathname.startsWith("/community/analytics")) return "analytics";
  return "details";
}

export function CommunityAdmin() {
  const router = useRouter();
  const section = sectionFor(usePathname());
  const [school, setSchool] = useState<School | null>(null);
  const [community, setCommunity] = useState<Community | null>(null);
  const [plans, setPlans] = useState<StorefrontPlan[]>([]);
  const [pendingMembers, setPendingMembers] = useState<string | null>(null);
  const [pendingReports, setPendingReports] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmOffline, setConfirmOffline] = useState(false);
  const [switching, setSwitching] = useState(false);

  const breadcrumbItems = useMemo(() => {
    const label = SECTION_LABELS[section];
    return label
      ? [{ label: "Community", href: "/community" }, { label }]
      : [{ label: "Community" }];
  }, [section]);
  useSetBreadcrumb(breadcrumbItems);

  const setNotice = useCallback((message: string | null) => {
    if (message) toast.success(message);
  }, []);

  const request = useCallback(
    async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
      if (!school) throw new Error("Select a school before managing the community.");
      const headers = new Headers(init.headers);
      headers.set("x-school-id", school.id);
      if (init.body && !headers.has("content-type")) {
        headers.set("content-type", "application/json");
      }
      const response = await fetch(path, {
        ...init,
        cache: "no-store",
        credentials: "include",
        headers,
      });
      const body = (await response.json().catch(() => null)) as (T & ApiError) | null;
      if (!response.ok) {
        throw new Error(
          communityApiErrorMessage(body, "The request could not be completed."),
        );
      }
      return body as T;
    },
    [school],
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    void fetch("/api/v1/schools", { credentials: "include", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { items: [] }))
      .then((body: { items?: School[] }) => {
        const selected = body.items?.find((item) => item.selected) ?? body.items?.[0];
        if (!selected) throw new Error("Create a school before managing the community.");
        if (active) setSchool(selected);
      })
      .catch((caught) => {
        if (active) {
          setError(errorMessage(caught, "Unable to load the community."));
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const refreshPending = useCallback(
    async (communityId: string) => {
      const base = `/api/v1/communities/${encodeURIComponent(communityId)}`;
      const [members, reports] = await Promise.all([
        request<{
          items?: unknown[];
          nextCursor?: string | null;
          statusCounts?: { pending?: number };
        }>(
          // One row is enough: the exact count comes with the first page.
          communityPagePath(`${base}/members`, null, { status: "pending", limit: "1" }),
        ).catch(() => ({ items: [] })),
        request<{ items?: unknown[]; nextCursor?: string | null }>(
          communityPagePath(`${base}/reports`, null, { status: "pending" }),
        ).catch(() => ({ items: [] })),
      ]);
      setPendingMembers(pendingLabel(members));
      setPendingReports(pendingLabel(reports));
    },
    [request],
  );

  useEffect(() => {
    if (!school) return;
    if (!hasSchoolPermission(school, "communities:read")) {
      setLoading(false);
      return;
    }
    let active = true;
    void (async () => {
      const detail = await request<Community>("/api/v1/community");
      const id = encodeURIComponent(detail.id);
      const [salesPage, planBody] = await Promise.all([
        hasSchoolPermission(school, "storefront:read")
          ? request<SalesPage>(`/api/v1/sales-pages/community/${id}`).catch(() => null)
          : null,
        request<{ items?: StorefrontPlan[] }>(`/api/v1/communities/${id}/plans`),
      ]);
      if (!active) return;
      setCommunity({ ...detail, salesPage });
      setPlans(planBody.items ?? []);
      if (detail.enabled) await refreshPending(detail.id);
    })()
      .catch((caught) => {
        if (active) setError(errorMessage(caught, "Unable to load the community."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [school, request, refreshPending]);

  const canWrite = hasSchoolPermission(school, "communities:write");
  const canModerate = hasSchoolPermission(school, "communities:moderate");
  const canEditWebsite = hasSchoolPermission(school, "storefront:write");
  const canReadAnalytics = hasSchoolPermission(school, "analytics:read");
  const host = school?.storefrontHost?.trim();
  const address = `${host || "[your-school]"}/join`;
  const salesPageUrl = storefrontUrl("/join", school?.storefrontOrigin);
  const communityUrl = storefrontUrl("/dashboard", school?.storefrontOrigin);
  const salesPageEditorHref =
    community?.salesPage?.pageId && canEditWebsite
      ? `/pages/${encodeURIComponent(community.salesPage.pageId)}/edit?redirectTo=${encodeURIComponent("/community")}&resourceType=community&resourceId=${encodeURIComponent(community.id)}`
      : null;

  async function copyAddress() {
    if (!salesPageUrl) return;
    try {
      await navigator.clipboard.writeText(salesPageUrl);
      setNotice("Sales page link copied.");
    } catch {
      setError("Unable to copy the link.");
    }
  }

  async function setEnabled(enabled: boolean) {
    if (!community || switching) return;
    setSwitching(true);
    setError(null);
    try {
      const updated = await request<Community>(`/api/v1/communities/${community.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled }),
      });
      setCommunity({ ...updated, salesPage: community.salesPage });
      setNotice(
        enabled
          ? "Your community is live."
          : "Your community is offline. Learners can't see or join it.",
      );
      setConfirmOffline(false);
    } catch (caught) {
      setError(errorMessage(caught, "Unable to update the community."));
    } finally {
      setSwitching(false);
    }
  }

  function renderBody() {
    if (!school) return null;
    const missing = missingCommunityPermission(section, school);
    if (missing) return <PermissionMessage permission={missing} />;
    if (!community) return null;
    if (!community.enabled && section === "setup") {
      return (
        <CommunitySetup
          school={school}
          community={community}
          plans={plans}
          setPlans={setPlans}
          request={request}
          address={address}
          onLive={(updated) => {
            setCommunity({ ...updated, salesPage: community.salesPage });
            setNotice("Your community is live.");
            router.replace("/community");
          }}
        />
      );
    }
    if (!isCommunitySetUp(community, plans)) {
      return (
        <>
          <CommunityNotSetUp
            school={school}
            community={community}
            address={address}
            canSetUp={canWrite}
          />
          <DocsResources area="community-setup" />
        </>
      );
    }

    const tabs = [
      {
        value: "details",
        label: "Details",
        href: "/community",
        count: null,
        icon: Settings,
      },
      {
        value: "memberships",
        label: "Members",
        href: "/community/memberships",
        count: pendingMembers,
        icon: Users,
      },
      {
        value: "spaces",
        label: "Spaces",
        href: "/community/spaces",
        count: null,
        icon: LayoutGrid,
      },
      {
        value: "posts",
        label: "Posts",
        href: "/community/posts",
        count: null,
        icon: CalendarClock,
      },
      {
        value: "reports",
        label: "Reports",
        href: "/community/reports",
        count: pendingReports,
        icon: Flag,
      },
      {
        value: "analytics",
        label: "Analytics",
        href: "/community/analytics",
        count: null,
        icon: BarChart3,
      },
    ] as const;
    const activeSection = section === "setup" ? "details" : section;

    return (
      <>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 max-w-full">
            <div className="flex min-w-0 items-center gap-3">
              <h1
                className="min-w-0 truncate text-2xl font-semibold tracking-tight"
                title={community.name}
              >
                {truncateText(community.name)}
              </h1>
              {community.enabled ? null : (
                <StatusBadge tone="muted">Offline</StatusBadge>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {community.enabled ? (
              communityUrl ? (
                <Button asChild variant="outline">
                  <a href={communityUrl} target="_blank" rel="noreferrer">
                    <ExternalLink /> View community
                  </a>
                </Button>
              ) : null
            ) : canWrite ? (
              <Button asChild>
                <Link href="/community/setup">Go live</Link>
              </Button>
            ) : null}
            {salesPageEditorHref ? (
              <Button asChild variant="outline">
                <Link href={salesPageEditorHref}>Edit sales page</Link>
              </Button>
            ) : null}
            {canWrite && community.enabled ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="sm" aria-label="More actions">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {salesPageUrl ? (
                    <DropdownMenuItem onSelect={() => void copyAddress()}>
                      Copy sales page link
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem
                    className="text-destructive"
                    onSelect={() => setConfirmOffline(true)}
                  >
                    Take offline
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        </div>
        {/* Same pill tabs as a product's Overview, Content and Settings. */}
        <PlatformTabNav
          ariaLabel="Community"
          className="-mt-1"
          linkComponent={Link}
          value={activeSection}
          items={tabs
            .filter((tab) => {
              if (tab.value === "details" || tab.value === "memberships" || tab.value === "spaces")
                return canWrite;
              if (tab.value === "posts" || tab.value === "reports") return canModerate;
              if (tab.value === "analytics") return canReadAnalytics;
              return true;
            })
            .map((tab) => {
              const Icon = tab.icon;
              return {
                value: tab.value,
                href: tab.href,
                label: tab.label,
                icon: <Icon />,
                badge: tab.count ? tab.count : undefined,
              };
            })}
        />
        {/* Panels stay mounted so switching tabs never reloads them. */}
        <div hidden={activeSection !== "details"}>
          <CommunityDetails
            school={school}
            community={community}
            setCommunity={setCommunity}
            plans={plans}
            setPlans={setPlans}
            request={request}
            address={address}
            salesPageUrl={salesPageUrl}
            salesPageEditorHref={salesPageEditorHref}
            setNotice={setNotice}
          />
        </div>
        {canWrite ? (
          <div hidden={activeSection !== "memberships"}>
            <CommunityMembers
              community={community}
              plans={plans}
              request={request}
              pendingCount={pendingMembers}
              onPendingChanged={() => void refreshPending(community.id)}
              setNotice={setNotice}
              setError={setError}
            />
          </div>
        ) : null}
        {canWrite ? (
          <div hidden={activeSection !== "spaces"}>
            <CommunitySpaces />
          </div>
        ) : null}
        {canModerate && activeSection === "posts" ? (
          // Mounted only while open, so it shows the worker's latest publishes.
          <CommunityPosts
            schoolId={school.id}
            schoolTimeZone={school.timeZone}
            request={request}
            setNotice={setNotice}
            setError={setError}
          />
        ) : null}
        {canModerate ? (
          <div hidden={activeSection !== "reports"}>
            <CommunityReports
              reportsPath={`/api/v1/communities/${encodeURIComponent(community.id)}/reports`}
              request={request}
              pendingCount={pendingReports}
              onPendingChanged={() => void refreshPending(community.id)}
              setNotice={setNotice}
              setError={setError}
            />
          </div>
        ) : null}
        {canReadAnalytics && activeSection === "analytics" ? (
          // Mounted only while open, so it shows the latest figures.
          <CommunityAnalytics communityId={community.id} plans={plans} request={request} />
        ) : null}
        <DocsResources area={`community-${activeSection}`} />
        <Dialog open={confirmOffline} onOpenChange={setConfirmOffline}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Take the community offline?</DialogTitle>
              <DialogDescription>
                Learners won&apos;t be able to see or join it, and members lose access
                until you bring it back. Nothing is deleted.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setConfirmOffline(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={switching}
                onClick={() => void setEnabled(false)}
              >
                {switching ? "Taking offline…" : "Take offline"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  return (
    <AuthGate>
      <main className="page-shell">
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {loading ? (
          <div className="rounded-xl border bg-card p-12 text-center text-sm text-muted-foreground">
            <CourseLitLoading />
          </div>
        ) : (
          // Each section loads under the tabs, which stay on screen.
          <InlineLoadingScope>{renderBody()}</InlineLoadingScope>
        )}
      </main>
    </AuthGate>
  );
}
