"use client";

import { PlatformSegmentedFilter } from "@courselit/components-library";
import { formatMoney } from "@courselit/api-contract/money";
import { Check, Clock, Copy, Download, Lock, Search, UserPlus } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { CourseLitInlineLoading, CourseLitLoadingIcon } from "@/components/loading";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/codelit/button";
import { Checkbox } from "@/components/ui/codelit/checkbox";
import {
  type BulkMemberAction,
  type BulkResponse,
  type BulkTotals,
  type MemberStatusCounts,
  bulkActionTargets,
  bulkProgressLabel,
  bulkRejectDialogCopy,
  bulkResultNotice,
  canApproveRequest,
  canOfferSelectAllMatching,
  canSelectMember,
  matchingBulkTargets,
  matchingMemberCount,
  runBulkInChunks,
  runBulkOnMatching,
  formatTotalPaid,
  paymentMethodLabel,
  rejectDialogCopy,
  saveCsvFile,
  shortSubscriptionId,
} from "@/lib/community-members";
import {
  matchesMemberFilter,
  memberFilterParams,
  trialBadgeText,
  trialConvertedText,
} from "@/lib/trial-visibility";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/codelit/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import { Input } from "@/components/ui/codelit/input";
import { Textarea } from "@/components/ui/codelit/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  type Community,
  COMMUNITY_TABLE_PAGE_SIZE,
  communityPagePath,
  type CommunityRequest,
  errorMessage,
  initials,
  type Membership,
  relativeDay,
  StatusBadge,
  type StorefrontPlan,
} from "./community-shared";
import { mutedLabel, restrictionLabel } from "@/lib/community-moderation";
import { createLatestLoad } from "@/lib/latest-load";
import { MemberModerationMenu } from "./community-member-moderation";
import { MemberProfileSummary } from "./community-member-profile";

type MemberFilter = "all" | "pending" | "active" | "trialing" | "rejected" | "banned";

const shortDate = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(iso));

function SubscriptionDetails({
  subscriptionId,
  method,
  onCopied,
}: {
  subscriptionId: string;
  method: string | null;
  onCopied: () => void;
}) {
  const label = paymentMethodLabel(method);
  return (
    <div className="mt-1 flex items-center gap-1 text-xs">
      {label ? <span>{label} ·</span> : null}
      <span className="font-mono" title={`Subscription ID: ${subscriptionId}`}>
        {shortSubscriptionId(subscriptionId)}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="size-6 px-0"
        aria-label="Copy subscription ID"
        onClick={() =>
          void navigator.clipboard.writeText(subscriptionId).then(onCopied, () => {})
        }
      >
        <Copy className="size-3" />
      </Button>
    </div>
  );
}

/** The membership's status, or its ban or suspension, and whether it's muted. */
function MemberStatus({ member }: { member: Membership }) {
  const restricted = restrictionLabel(member, shortDate);
  const muted = mutedLabel(member, shortDate);
  return (
    <div className="flex flex-col items-start gap-1">
      {restricted ? (
        <StatusBadge tone="danger">{restricted}</StatusBadge>
      ) : (
        <MembershipStatusBadge status={member.status} />
      )}
      {muted ? <StatusBadge tone="warning">{muted}</StatusBadge> : null}
      {trialBadgeText(member) ? (
        <StatusBadge tone="warning">{trialBadgeText(member)}</StatusBadge>
      ) : null}
    </div>
  );
}

function MembershipStatusBadge({ status }: { status: Membership["status"] }) {
  switch (status) {
    case "active":
      return <StatusBadge tone="success">Active</StatusBadge>;
    case "pending":
      return <StatusBadge tone="warning">Waiting</StatusBadge>;
    case "rejected":
      return <StatusBadge tone="danger">Rejected</StatusBadge>;
    case "payment_failed":
      return <StatusBadge tone="danger">Payment failed</StatusBadge>;
    case "expired":
      return <StatusBadge tone="muted">Expired</StatusBadge>;
    default:
      return <StatusBadge tone="muted">Paused</StatusBadge>;
  }
}

export function CommunityMembers({
  community,
  plans,
  request,
  pendingCount,
  onPendingChanged,
  setNotice,
  setError,
}: {
  community: Community;
  plans: StorefrontPlan[];
  request: CommunityRequest;
  pendingCount: string | null;
  onPendingChanged: () => void;
  setNotice: (value: string | null) => void;
  setError: (value: string | null) => void;
}) {
  const [filter, setFilter] = useState<MemberFilter>("all");
  const [members, setMembers] = useState<Membership[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toReject, setToReject] = useState<{
    member: Membership;
    removing: boolean;
  } | null>(null);
  const [reason, setReason] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  /** Every member matching the filter and search is selected, loaded or not. */
  const [allMatching, setAllMatching] = useState(false);
  const [statusCounts, setStatusCounts] = useState<MemberStatusCounts | null>(null);
  const [bulkReject, setBulkReject] = useState<{
    action: "reject" | "remove";
    ids: string[] | "matching";
  } | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [invitePlanId, setInvitePlanId] = useState("");
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const activePlans = plans
    .filter((plan) => plan.status === "active")
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));

  function openInvite() {
    setInviteEmail("");
    setInviteName("");
    setInvitePlanId(activePlans[0]?.id ?? "");
    setInviteError(null);
    setInviteOpen(true);
  }

  async function sendInvite() {
    if (inviting || !inviteEmail.trim() || !invitePlanId) return;
    setInviting(true);
    setInviteError(null);
    try {
      const invited = await request<Membership>(membersPath, {
        method: "POST",
        body: JSON.stringify({
          email: inviteEmail.trim(),
          name: inviteName.trim(),
          planId: invitePlanId,
        }),
      });
      setInviteOpen(false);
      setNotice(`Invited ${invited.member?.email ?? inviteEmail.trim()}.`);
      onPendingChanged();
      await load();
    } catch (caught) {
      setInviteError(errorMessage(caught, "Unable to send the invite."));
    } finally {
      setInviting(false);
    }
  }

  const planNames = new Map(plans.map((plan) => [plan.id, plan.name]));
  const membersPath = `/api/v1/communities/${encodeURIComponent(community.id)}/members`;

  const [loads] = useState(createLatestLoad);
  const load = useCallback(
    async (cursor?: string | null) => {
      const isLatest = cursor ? loads.join() : loads.start();
      const body = await request<{
        items?: Membership[];
        nextCursor?: string | null;
        statusCounts?: MemberStatusCounts;
      }>(
        communityPagePath(membersPath, cursor, {
          limit: String(COMMUNITY_TABLE_PAGE_SIZE),
          ...memberFilterParams(filter),
          search: search || undefined,
        }),
      );
      if (!isLatest()) return;
      setMembers((items) =>
        cursor ? [...items, ...(body.items ?? [])] : (body.items ?? []),
      );
      setNextCursor(body.nextCursor ?? null);
      if (!cursor) {
        setSelectedIds(new Set());
        setAllMatching(false);
        setStatusCounts(body.statusCounts ?? null);
      }
    },
    [filter, loads, membersPath, request, search],
  );

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSearch(searchInput.trim());
  }

  async function exportMembers() {
    if (exporting) return;
    setExporting(true);
    try {
      const params = new URLSearchParams();
      if (filter !== "all") params.set("status", filter);
      if (search) params.set("search", search);
      const query = params.toString();
      const file = await request<{
        fileName: string;
        csv: string;
        rowCount: number;
        truncated: boolean;
      }>(`${membersPath}/export${query ? `?${query}` : ""}`);
      saveCsvFile(file.fileName, file.csv);
      setNotice(
        file.truncated
          ? `Exported the first ${file.rowCount.toLocaleString()} members.`
          : `Exported ${file.rowCount.toLocaleString()} ${file.rowCount === 1 ? "member" : "members"}.`,
      );
    } catch (caught) {
      setError(errorMessage(caught, "Unable to export members."));
    } finally {
      setExporting(false);
    }
  }

  const selectableMembers = members.filter(canSelectMember);
  const allSelected =
    selectableMembers.length > 0 &&
    selectableMembers.every((member) => selectedIds.has(member.id));
  const bulkTargets = bulkActionTargets(members, selectedIds);
  const matchingCount = matchingMemberCount(statusCounts, filter);
  const matchingTargets = matchingBulkTargets(statusCounts, filter);
  /** How many members each action reaches with the current selection. */
  const targetCounts: Record<BulkMemberAction, number> = allMatching
    ? matchingTargets
    : {
        approve: bulkTargets.approve.length,
        reject: bulkTargets.reject.length,
        remove: bulkTargets.remove.length,
      };
  const offerAllMatching =
    !allMatching &&
    canOfferSelectAllMatching({
      allLoadedSelected: allSelected,
      loadedCount: selectableMembers.length,
      matchingCount,
    });
  const selectionCount = allMatching ? (matchingCount ?? 0) : selectedIds.size;

  function clearSelection() {
    setSelectedIds(new Set());
    setAllMatching(false);
  }

  function toggleSelected(id: string, checked: boolean) {
    // Unticking one member ends "everyone matching"; the loaded ones stay ticked.
    setAllMatching(false);
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /**
   * Sends a bulk action: named members go in requests of at most 100, and
   * "everyone matching" lets the API walk the filter a page at a time.
   */
  async function runBulk(
    action: BulkMemberAction,
    target: string[] | "matching",
    rejectionReason?: string,
  ) {
    if (bulkBusy || (target !== "matching" && target.length === 0)) return false;
    setBulkBusy(true);
    const bulkPath = `${membersPath}/bulk`;
    const send = (body: Record<string, unknown>) =>
      request<BulkResponse>(bulkPath, {
        method: "POST",
        body: JSON.stringify({ action, rejectionReason, ...body }),
      });
    try {
      let totals: BulkTotals;
      let skipped = 0;
      if (target === "matching") {
        const expected = matchingTargets[action];
        setBulkProgress(bulkProgressLabel(action, 0, expected));
        totals = await runBulkOnMatching(
          (cursor) =>
            send({
              match: {
                status: memberFilterParams(filter).status,
                search: search || undefined,
              },
              cursor: cursor ?? undefined,
            }),
          (done) => setBulkProgress(bulkProgressLabel(action, done, expected)),
        );
        // The API leaves out requests still waiting on payment and the owner.
        if (!totals.requestError) {
          skipped = Math.max(0, expected - totals.succeeded - totals.failed);
        }
      } else {
        totals = await runBulkInChunks(
          target,
          (membershipIds) => send({ membershipIds }),
          (done, total) => setBulkProgress(bulkProgressLabel(action, done, total)),
        );
      }
      const notice = bulkResultNotice(action, totals, skipped);
      if (totals.requestError) {
        setError(
          `${notice} ${errorMessage(totals.requestError, "The rest couldn't be updated.")}`,
        );
      } else if (totals.failed > 0) {
        setError(totals.firstError ? `${notice} ${totals.firstError}` : notice);
      } else {
        setNotice(notice);
      }
      onPendingChanged();
      await load();
      return true;
    } catch (caught) {
      setError(errorMessage(caught, "Unable to update the members."));
      return false;
    } finally {
      setBulkBusy(false);
      setBulkProgress(null);
    }
  }

  async function confirmBulkReject() {
    if (!bulkReject || !reason.trim()) return;
    const done = await runBulk(bulkReject.action, bulkReject.ids, reason.trim());
    if (done) {
      setBulkReject(null);
      setReason("");
    }
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    // The selection belongs to the list being left: a bulk action on "every
    // matching member" must not run against the new filter.
    setSelectedIds(new Set());
    setAllMatching(false);
    void load()
      .catch((caught) => {
        if (active) setError(errorMessage(caught, "Unable to load members."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [load, setError]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      await load(nextCursor);
    } catch (caught) {
      setError(errorMessage(caught, "Unable to load more members."));
    } finally {
      setLoadingMore(false);
    }
  }

  async function updateMember(
    member: Membership,
    update: Partial<Pick<Membership, "status" | "role" | "rejectionReason">>,
    notice: string,
  ) {
    setBusyId(member.id);
    try {
      const updated = await request<Membership>(
        `/api/v1/community-memberships/${member.id}`,
        { method: "PATCH", body: JSON.stringify(update) },
      );
      // The update returns the membership alone; keep what only the list
      // adds, such as the subscription and total paid (#1208).
      setMembers((items) =>
        items
          .map((item) => (item.id === updated.id ? { ...item, ...updated } : item))
          .filter((item) => matchesMemberFilter(item, filter)),
      );
      if (update.status) onPendingChanged();
      setNotice(notice);
      return true;
    } catch (caught) {
      setError(errorMessage(caught, "Unable to update the membership."));
      return false;
    } finally {
      setBusyId(null);
    }
  }

  const rejectCopy = bulkReject
    ? bulkRejectDialogCopy(
        bulkReject.action,
        bulkReject.ids === "matching"
          ? matchingTargets[bulkReject.action]
          : bulkReject.ids.length,
      )
    : rejectDialogCopy({
        removing: toReject?.removing ?? false,
        paymentReceived: toReject?.member.paymentReceived,
      });

  async function confirmReject() {
    if (!toReject || !reason.trim()) return;
    const done = await updateMember(
      toReject.member,
      { status: "rejected", rejectionReason: reason.trim() },
      toReject.removing
        ? "Member removed."
        : toReject.member.paymentReceived
          ? "Request rejected and payment refunded."
          : "Request rejected.",
    );
    if (done) {
      setToReject(null);
      setReason("");
    }
  }

  return (
    <section className="space-y-4">
      {pendingCount && filter !== "pending" ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-[var(--primary-soft)] px-5 py-4 text-sm">
          <p className="flex items-center gap-3">
            <Clock className="size-5 shrink-0" />
            <span>
              <span className="font-medium">
                {pendingCount} {pendingCount === "1" ? "person is" : "people are"} waiting
                to join.
              </span>{" "}
              Read why they want to join, then approve or reject.
            </span>
          </p>
          <Button type="button" variant="ghost" size="sm" onClick={() => setFilter("pending")}>
            Show requests
          </Button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PlatformSegmentedFilter<MemberFilter>
          ariaLabel="Filter members"
          value={filter}
          onChange={setFilter}
          items={[
            { value: "all", label: "All" },
            { value: "pending", label: "Waiting", count: pendingCount },
            { value: "active", label: "Active" },
            { value: "trialing", label: "On trial" },
            { value: "rejected", label: "Rejected" },
            { value: "banned", label: "Banned" },
          ]}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={exporting}
            onClick={() => void exportMembers()}
          >
            {exporting ? <CourseLitLoadingIcon size={14} /> : <Download />} Export CSV
          </Button>
          <Button
            type="button"
            onClick={openInvite}
            disabled={!community.enabled || activePlans.length === 0}
            title={
              community.enabled
                ? undefined
                : "Make the community live before inviting people."
            }
          >
            <UserPlus /> Invite
          </Button>
        </div>
      </div>
      <form className="flex max-w-xl gap-2" onSubmit={submitSearch}>
        <Input
          aria-label="Search members"
          placeholder="Search by name or email…"
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
        />
        <Button type="submit" variant="outline">
          <Search className="size-4" />
          Search
        </Button>
      </form>
      {selectionCount > 0 ? (
        <div className="space-y-2 rounded-xl border bg-muted/40 px-4 py-2 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="font-medium" aria-live="polite">
              {bulkProgress ??
                (allMatching
                  ? `All ${selectionCount.toLocaleString()} matching selected`
                  : `${selectionCount.toLocaleString()} selected`)}
            </span>
            <div className="flex flex-wrap gap-1">
              {targetCounts.approve > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={bulkBusy}
                  onClick={() =>
                    void runBulk("approve", allMatching ? "matching" : bulkTargets.approve)
                  }
                >
                  <Check /> Approve ({targetCounts.approve.toLocaleString()})
                </Button>
              ) : null}
              {targetCounts.reject > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={bulkBusy}
                  onClick={() => {
                    setReason("");
                    setBulkReject({
                      action: "reject",
                      ids: allMatching ? "matching" : bulkTargets.reject,
                    });
                  }}
                >
                  Reject ({targetCounts.reject.toLocaleString()})
                </Button>
              ) : null}
              {targetCounts.remove > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={bulkBusy}
                  onClick={() => {
                    setReason("");
                    setBulkReject({
                      action: "remove",
                      ids: allMatching ? "matching" : bulkTargets.remove,
                    });
                  }}
                >
                  Remove ({targetCounts.remove.toLocaleString()})
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={bulkBusy}
                onClick={clearSelection}
              >
                Clear
              </Button>
            </div>
          </div>
          {offerAllMatching ? (
            <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
              All {selectedIds.size.toLocaleString()} loaded members are selected.{" "}
              <Button
                type="button"
                variant="soft"
                size="sm"
                disabled={bulkBusy}
                onClick={() => setAllMatching(true)}
              >
                Select all {(matchingCount ?? 0).toLocaleString()} members matching this
                {search ? " search" : " filter"}
              </Button>
            </p>
          ) : allMatching ? (
            <p className="flex flex-wrap items-center gap-2 text-muted-foreground">
              Actions apply to every member matching this{search ? " search" : " filter"},
              including ones not loaded yet.
              {targetCounts.approve > 0
                ? " Approve skips requests still waiting on payment."
                : ""}
              {targetCounts.remove > 0 ? " The owner is never removed." : ""}{" "}
              <Button
                type="button"
                variant="soft"
                size="sm"
                disabled={bulkBusy}
                onClick={clearSelection}
              >
                Clear selection
              </Button>
            </p>
          ) : null}
        </div>
      ) : null}
      {loading ? (
        <div className="rounded-xl border bg-card p-12 text-center">
          <CourseLitInlineLoading label="Loading members…" />
        </div>
      ) : members.length === 0 ? (
        <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
          {search
            ? "No members match your search."
            : filter === "pending"
              ? "Nobody is waiting to join."
              : filter === "rejected"
                ? "No rejected members."
                : filter === "banned"
                  ? "Nobody is banned or suspended."
                  : filter === "trialing"
                    ? "Nobody is on a free trial."
                    : "No members yet. Share your sales page to invite learners."}
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <Checkbox
                  aria-label="Select all members"
                  checked={allSelected || allMatching}
                  disabled={selectableMembers.length === 0 || bulkBusy}
                  onCheckedChange={(checked) => {
                    setAllMatching(false);
                    setSelectedIds(
                      checked === true
                        ? new Set(selectableMembers.map((member) => member.id))
                        : new Set(),
                    );
                  }}
                />
              </TableHead>
              <TableHead>Member</TableHead>
              <TableHead>Plan</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Joined</TableHead>
              <TableHead>Last seen</TableHead>
              <TableHead className="text-right">Posts</TableHead>
              <TableHead className="text-right">Total paid</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((member) => {
              const name =
                member.member?.name ?? member.learnerId ?? member.adminUserId ?? "Unknown";
              const busy = busyId === member.id;
              return (
                <TableRow
                  key={member.id}
                  className={member.status === "pending" ? "bg-muted/30" : undefined}
                >
                  <TableCell className="align-top">
                    {canSelectMember(member) ? (
                      <Checkbox
                        className="mt-2.5"
                        aria-label={`Select ${name}`}
                        checked={allMatching || selectedIds.has(member.id)}
                        disabled={bulkBusy}
                        onCheckedChange={(checked) =>
                          toggleSelected(member.id, checked === true)
                        }
                      />
                    ) : null}
                  </TableCell>
                  <TableCell className="align-top">
                    <div className="flex items-center gap-3">
                      <Avatar className="size-9">
                        {member.member?.imageUrl ? (
                          <AvatarImage src={member.member.imageUrl} alt={name} />
                        ) : null}
                        <AvatarFallback>{initials(name)}</AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <p className="truncate font-medium">{name}</p>
                        {member.member?.email ? (
                          <p className="truncate text-xs text-muted-foreground">
                            {member.member.email}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    {member.profile ? (
                      <div className="pl-12">
                        <MemberProfileSummary
                          name={name}
                          imageUrl={member.member?.imageUrl ?? null}
                          profile={member.profile}
                        />
                      </div>
                    ) : null}
                    {member.status === "pending" ? (
                      <div className="mt-2 max-w-sm rounded-md border bg-card px-3 py-2">
                        {member.paymentReceived ? (
                          <p className="mb-1">
                            <StatusBadge tone="success">Paid</StatusBadge>
                          </p>
                        ) : member.awaitingPayment ? (
                          <div className="mb-1 space-y-1">
                            <StatusBadge tone="warning">Payment not completed</StatusBadge>
                            <p className="text-xs text-muted-foreground">
                              They started paying but didn&apos;t finish. You can approve
                              once their payment comes in.
                            </p>
                          </div>
                        ) : null}
                        <p className="text-xs text-muted-foreground">
                          Why they want to join
                        </p>
                        <p className="text-sm">
                          {member.joiningReason
                            ? `“${member.joiningReason}”`
                            : "No reason given."}
                        </p>
                      </div>
                    ) : member.status === "rejected" && member.rejectionReason ? (
                      <p className="mt-2 max-w-sm text-xs text-muted-foreground">
                        Rejected: {member.rejectionReason}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="align-top text-muted-foreground">
                    {member.paymentPlanId
                      ? (planNames.get(member.paymentPlanId) ?? "Archived plan")
                      : "—"}
                    {member.subscriptionId ? (
                      <SubscriptionDetails
                        subscriptionId={member.subscriptionId}
                        method={member.subscriptionMethod ?? null}
                        onCopied={() => setNotice("Subscription ID copied.")}
                      />
                    ) : null}
                    {trialConvertedText(member) ? (
                      <p className="mt-1 text-xs">{trialConvertedText(member)}</p>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <MemberStatus member={member} />
                  </TableCell>
                  <TableCell>
                    {member.role === "owner" ? (
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <Lock className="size-3.5" /> Owner
                      </span>
                    ) : member.status === "active" ? (
                      <Select
                        value={member.role}
                        disabled={busy}
                        onValueChange={(value) =>
                          void updateMember(
                            member,
                            { role: value as Membership["role"] },
                            "Role updated.",
                          )
                        }
                      >
                        <SelectTrigger className="h-8 w-32" aria-label={`Role for ${name}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="member">Member</SelectItem>
                          <SelectItem value="moderator">Moderator</SelectItem>
                        </SelectContent>
                      </Select>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {relativeDay(member.createdAt)}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {member.lastSeenAt ? relativeDay(member.lastSeenAt) : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {member.postsCount ?? 0}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatTotalPaid(member.totalPaid, (amountMinor, currency) =>
                      formatMoney(amountMinor, currency),
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-start justify-end gap-1">
                      {member.role === "owner" ? null : member.status === "pending" ? (
                        <div className="flex justify-end gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={() => {
                              setReason("");
                              setToReject({ member, removing: false });
                            }}
                          >
                            Reject
                          </Button>
                          {canApproveRequest(member) ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={busy}
                              onClick={() =>
                                void updateMember(
                                  member,
                                  { status: "active", rejectionReason: null },
                                  `${name} is in.`,
                                )
                              }
                            >
                              <Check /> Approve
                            </Button>
                          ) : null}
                        </div>
                      ) : member.status === "rejected" ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            void updateMember(
                              member,
                              { status: "active", rejectionReason: null },
                              `${name} is back in.`,
                            )
                          }
                        >
                          Let back in
                        </Button>
                      ) : member.status === "active" ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => {
                            setReason("");
                            setToReject({ member, removing: true });
                          }}
                        >
                          Remove
                        </Button>
                      ) : null}
                      {member.role === "owner" ? null : (
                        <MemberModerationMenu
                          member={member}
                          name={name}
                          request={request}
                          setNotice={setNotice}
                          setError={setError}
                          onChanged={(updated) =>
                            setMembers((items) =>
                              items
                                .map((item) =>
                                  item.id === updated.id ? { ...item, ...updated } : item,
                                )
                                .filter((item) => matchesMemberFilter(item, filter)),
                            )
                          }
                        />
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {nextCursor && !loading ? (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="outline"
            disabled={loadingMore}
            onClick={() => void loadMore()}
          >
            {loadingMore ? <CourseLitLoadingIcon size={14} /> : "Load more members"}
          </Button>
        </div>
      ) : null}
      <Dialog
        open={Boolean(toReject || bulkReject)}
        onOpenChange={(open) => {
          if (!open) {
            setToReject(null);
            setBulkReject(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{rejectCopy.title}</DialogTitle>
            <DialogDescription>{rejectCopy.description}</DialogDescription>
          </DialogHeader>
          <Textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Reason"
            aria-label="Reason"
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setToReject(null);
                setBulkReject(null);
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={!reason.trim() || busyId !== null || bulkBusy}
              onClick={() => void (bulkReject ? confirmBulkReject() : confirmReject())}
            >
              {rejectCopy.confirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Invite to the community</DialogTitle>
            <DialogDescription>
              They join right away on the plan you pick, with its included products, and
              get an email to sign in. No payment is taken.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void sendInvite();
            }}
          >
            <div className="field">
              <label htmlFor="community-invite-email">Email</label>
              <Input
                id="community-invite-email"
                type="email"
                required
                autoFocus
                value={inviteEmail}
                onChange={(event) => setInviteEmail(event.target.value)}
                placeholder="name@example.com"
              />
            </div>
            <div className="field">
              <label htmlFor="community-invite-name">Name (optional)</label>
              <Input
                id="community-invite-name"
                maxLength={200}
                value={inviteName}
                onChange={(event) => setInviteName(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="community-invite-plan">Plan</label>
              <Select value={invitePlanId} onValueChange={setInvitePlanId}>
                <SelectTrigger id="community-invite-plan">
                  <SelectValue placeholder="Choose a plan" />
                </SelectTrigger>
                <SelectContent>
                  {activePlans.map((plan) => (
                    <SelectItem key={plan.id} value={plan.id}>
                      {plan.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {inviteError ? (
              <p role="alert" className="text-sm text-destructive">
                {inviteError}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setInviteOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={inviting || !inviteEmail.trim() || !invitePlanId}
              >
                {inviting ? "Inviting…" : "Send invite"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
