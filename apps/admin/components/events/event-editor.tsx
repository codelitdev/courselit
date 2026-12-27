"use client";

import { PlatformSegmentedFilter } from "@courselit/components-library";
import type { Editor } from "@frontlit/text-editor";
import { Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type ComponentProps,
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { toast } from "sonner";
import { CommunityCard } from "@/components/communities/community-shared";
import { EmptyState } from "@/components/empty-state";
import { CourseLitInlineLoading } from "@/components/loading";
import { RichTextEditor } from "@/components/products/rich-text-editor";
import { Button } from "@/components/ui/codelit/button";
import { Checkbox } from "@/components/ui/codelit/checkbox";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  type AdminEvent,
  browserTimeZone,
  EVENT_AUDIENCE_LABELS,
  type EventForm,
  type EventRsvp,
  emptyEventForm,
  eventErrorMessage,
  eventFormToBody,
  eventPublishWarnings,
  eventTimeSummary,
  eventToForm,
  scheduleTimeZone,
  timeZoneOptions,
} from "@/lib/events";
import { createLatestLoad } from "@/lib/latest-load";
import { schoolRequest } from "@/lib/school-api";
import { EventStatusBadge } from "./event-list";

type Product = { id: string; title: string };
type CommunityPlan = { id: string; name: string; status: string };

function editorContent(value: string): ComponentProps<typeof Editor>["initialContent"] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    // Plain-text descriptions are valid editor input.
  }
  return value;
}

async function loadProducts(schoolId: string): Promise<Product[]> {
  const items: Product[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 10; page += 1) {
    const query = new URLSearchParams({ limit: "50" });
    if (cursor) query.set("cursor", cursor);
    const result = await schoolRequest<{ items?: Product[]; nextCursor?: string | null }>(
      schoolId,
      `/api/v1/products?${query.toString()}`,
    );
    if (!result.ok || !result.body) break;
    items.push(...(result.body.items ?? []));
    cursor = result.body.nextCursor ?? null;
    if (!cursor) break;
  }
  return items;
}

/** The school's community plans; null when it has no community. */
async function loadCommunityPlans(schoolId: string): Promise<CommunityPlan[] | null> {
  const community = await schoolRequest<{ id?: string }>(schoolId, "/api/v1/community");
  if (!community.ok || !community.body?.id) return null;
  const plans = await schoolRequest<{ items?: CommunityPlan[] }>(
    schoolId,
    `/api/v1/communities/${encodeURIComponent(community.body.id)}/plans`,
  );
  return plans.body?.items ?? [];
}

function toggle(list: string[], id: string, on: boolean): string[] {
  return on ? [...new Set([...list, id])] : list.filter((item) => item !== id);
}

function EventRsvps({ schoolId, eventId }: { schoolId: string; eventId: string }) {
  const [filter, setFilter] = useState<"all" | "going" | "not_going">("going");
  const [items, setItems] = useState<EventRsvp[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [loads] = useState(createLatestLoad);

  const load = useCallback(
    async (cursor: string | null) => {
      const isLatest = cursor ? loads.join() : loads.start();
      const query = new URLSearchParams({ limit: "50" });
      if (filter !== "all") query.set("response", filter);
      if (cursor) query.set("cursor", cursor);
      const result = await schoolRequest<{ items?: EventRsvp[]; nextCursor?: string | null }>(
        schoolId,
        `/api/v1/events/${encodeURIComponent(eventId)}/rsvps?${query.toString()}`,
      );
      if (!isLatest()) return;
      if (!result.ok) {
        setError(eventErrorMessage(result, "Unable to load RSVPs."));
        setItems((current) => current ?? []);
        return;
      }
      setError(null);
      setItems((current) => [
        ...(cursor ? (current ?? []) : []),
        ...(result.body?.items ?? []),
      ]);
      setNextCursor(result.body?.nextCursor ?? null);
    },
    [eventId, filter, loads, schoolId],
  );

  useEffect(() => {
    setItems(null);
    setNextCursor(null);
    void load(null);
  }, [load]);

  return (
    <CommunityCard
      title="RSVPs"
      description="Who answered. Those going get reminder emails a day and an hour before the start."
      action={
        <PlatformSegmentedFilter
          ariaLabel="RSVP answer"
          value={filter}
          onChange={setFilter}
          items={[
            { value: "going", label: "Going" },
            { value: "not_going", label: "Not going" },
            { value: "all", label: "All" },
          ]}
        />
      }
    >
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {items === null ? (
        <CourseLitInlineLoading label="Loading RSVPs…" className="py-6" />
      ) : items.length === 0 ? (
        <EmptyState icon={Users} title="No answers yet" className="p-6" />
      ) : (
        <Table framed={false}>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Answer</TableHead>
              <TableHead>Answered</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((rsvp) => (
              <TableRow key={rsvp.contactId}>
                <TableCell>{rsvp.name || "—"}</TableCell>
                <TableCell>
                  <Link
                    href={`/contacts/${encodeURIComponent(rsvp.contactId)}`}
                    className="hover:underline"
                  >
                    {rsvp.email}
                  </Link>
                </TableCell>
                <TableCell>
                  {rsvp.response === "going" ? "Going" : "Not going"}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {new Date(rsvp.respondedAt).toLocaleString()}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {nextCursor ? (
        <Button variant="outline" size="sm" onClick={() => void load(nextCursor)}>
          Load more
        </Button>
      ) : null}
    </CommunityCard>
  );
}

/**
 * Creates an event (`event` null) or edits one, with its publish, cancel and
 * delete actions and its RSVPs.
 */
export function EventEditor({
  schoolId,
  schoolTimeZone,
  event: initialEvent,
  canWriteProducts,
  canWriteCommunity,
}: {
  schoolId: string;
  /** New events start in the school's time zone, else the viewer's. */
  schoolTimeZone?: string | null;
  event: AdminEvent | null;
  canWriteProducts: boolean;
  canWriteCommunity: boolean;
}) {
  const router = useRouter();
  const [event, setEvent] = useState<AdminEvent | null>(initialEvent);
  const viewerZone = useMemo(() => browserTimeZone(), []);
  const [form, setForm] = useState<EventForm>(() =>
    initialEvent
      ? eventToForm(initialEvent)
      : emptyEventForm(scheduleTimeZone(schoolTimeZone, viewerZone)),
  );
  const [descriptionVersion, setDescriptionVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<"publish" | "cancel" | "delete" | null>(null);
  const [acting, setActing] = useState(false);
  const [products, setProducts] = useState<Product[] | null>(null);
  const [plans, setPlans] = useState<CommunityPlan[] | null | undefined>(undefined);
  const zones = useMemo(() => timeZoneOptions(form.timeZone), [form.timeZone]);

  const canWrite = event
    ? event.audience === "product"
      ? canWriteProducts
      : event.audience === "community"
        ? canWriteCommunity
        : canWriteProducts || canWriteCommunity
    : canWriteProducts || canWriteCommunity;

  useEffect(() => {
    if (form.audience === "product" && products === null) {
      void loadProducts(schoolId).then(setProducts);
    }
    if (form.audience === "community" && plans === undefined) {
      void loadCommunityPlans(schoolId).then(setPlans);
    }
  }, [form.audience, plans, products, schoolId]);

  const update = (next: Partial<EventForm>) => setForm((current) => ({ ...current, ...next }));

  async function submit(submitEvent: FormEvent) {
    submitEvent.preventDefault();
    const checked = eventFormToBody(form);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setSaving(true);
    setError(null);
    const result = await schoolRequest<AdminEvent>(
      schoolId,
      event ? `/api/v1/events/${encodeURIComponent(event.id)}` : "/api/v1/events",
      { method: event ? "PATCH" : "POST", body: checked.body },
    );
    setSaving(false);
    if (!result.ok || !result.body) {
      setError(eventErrorMessage(result, "Unable to save this event."));
      return;
    }
    if (!event) {
      toast.success("Event created as a draft.");
      router.push(`/events/${encodeURIComponent(result.body.id)}`);
      return;
    }
    setEvent(result.body);
    toast.success("Event saved.");
  }

  async function runAction(action: "publish" | "cancel" | "delete") {
    if (!event) return;
    setActing(true);
    const base = `/api/v1/events/${encodeURIComponent(event.id)}`;
    const result =
      action === "delete"
        ? await schoolRequest<{ id: string }>(schoolId, base, { method: "DELETE" })
        : await schoolRequest<AdminEvent>(schoolId, `${base}/${action}`, { method: "POST" });
    setActing(false);
    setConfirm(null);
    if (!result.ok) {
      toast.error(eventErrorMessage(result, "Unable to update this event."));
      return;
    }
    if (action === "delete") {
      toast.success("Event deleted.");
      router.push("/events");
      return;
    }
    setEvent(result.body as AdminEvent);
    toast.success(action === "publish" ? "Event published." : "Event cancelled.");
  }

  const ended = event ? new Date(event.endsAt).getTime() <= Date.now() : false;
  const time = event ? eventTimeSummary(event, viewerZone) : null;
  const selectablePlans = (plans ?? []).filter(
    (plan) => plan.status === "active" || form.communityPlanIds.includes(plan.id),
  );

  return (
    <div className="space-y-6">
      {event ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1 text-sm">
            <EventStatusBadge status={event.status} />
            {time ? (
              <div className="text-muted-foreground">
                {time.local}
                {time.eventZone ? ` · ${time.eventZone}` : ""}
              </div>
            ) : null}
          </div>
          {canWrite ? (
            <div className="flex flex-wrap gap-2">
              {event.status === "draft" ? (
                <Button onClick={() => setConfirm("publish")}>Publish</Button>
              ) : null}
              {event.status === "published" ? (
                <Button variant="outline" onClick={() => setConfirm("cancel")}>
                  Cancel event
                </Button>
              ) : null}
              <Button variant="outline" onClick={() => setConfirm("delete")}>
                Delete
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <form onSubmit={submit} noValidate className="space-y-6">
        <CommunityCard title="Details">
          <div className="space-y-2">
            <Label htmlFor="event-title">Title</Label>
            <Input
              id="event-title"
              value={form.title}
              onChange={(change) => update({ title: change.target.value })}
              placeholder="Monthly Q&A"
              maxLength={200}
              disabled={!canWrite}
            />
          </div>
          <div className="space-y-2">
            <span className="text-sm font-medium">Description</span>
            <RichTextEditor
              key={descriptionVersion}
              school={{ id: schoolId }}
              purpose="product_content"
              initialContent={editorContent(form.description)}
              refresh={descriptionVersion}
              onChange={(document) => update({ description: JSON.stringify(document) })}
              placeholder="What will you cover? Who is it for?"
              className="rounded-md border bg-card"
              contentClassName="max-w-none"
              editorClassName="min-h-[120px]"
            />
          </div>
        </CommunityCard>

        <CommunityCard
          title="Date and time"
          description="Enter the time in the event's time zone. Attendees also see it in their own."
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="event-starts">Starts</Label>
              <Input
                id="event-starts"
                type="datetime-local"
                value={form.startsAt}
                onChange={(change) => update({ startsAt: change.target.value })}
                disabled={!canWrite}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="event-ends">Ends</Label>
              <Input
                id="event-ends"
                type="datetime-local"
                value={form.endsAt}
                onChange={(change) => update({ endsAt: change.target.value })}
                disabled={!canWrite}
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label>Time zone</Label>
            <Select
              value={form.timeZone}
              onValueChange={(value) => update({ timeZone: value })}
              disabled={!canWrite}
            >
              <SelectTrigger aria-label="Time zone">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                {zones.map((zone) => (
                  <SelectItem key={zone} value={zone}>
                    {zone.replace(/_/g, " ")}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CommunityCard>

        <CommunityCard
          title="Links"
          description="The join link is shown only to people who can attend, from 15 minutes before the start until the end."
        >
          <div className="space-y-2">
            <Label htmlFor="event-join">Join link</Label>
            <Input
              id="event-join"
              type="url"
              value={form.joinUrl}
              onChange={(change) => update({ joinUrl: change.target.value })}
              placeholder="https://zoom.us/j/…"
              disabled={!canWrite}
            />
            <p className="text-xs text-muted-foreground">
              Zoom, Google Meet, YouTube Live or any other link.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="event-recording">Recording link (optional)</Label>
            <Input
              id="event-recording"
              type="url"
              value={form.recordingUrl}
              onChange={(change) => update({ recordingUrl: change.target.value })}
              placeholder="https://…"
              disabled={!canWrite}
            />
            <p className="text-xs text-muted-foreground">
              Shown to attendees after the event ends.
            </p>
          </div>
        </CommunityCard>

        <CommunityCard title="Who can attend">
          <Select
            value={form.audience}
            onValueChange={(value) => update({ audience: value as EventForm["audience"] })}
            disabled={!canWrite}
          >
            <SelectTrigger aria-label="Who can attend">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(["public", "community", "product"] as const)
                .filter((audience) =>
                  audience === "product"
                    ? canWriteProducts || form.audience === "product"
                    : audience === "community"
                      ? canWriteCommunity || form.audience === "community"
                      : true,
                )
                .map((audience) => (
                  <SelectItem key={audience} value={audience}>
                    {EVENT_AUDIENCE_LABELS[audience]}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          {form.audience === "public" ? (
            <p className="text-sm text-muted-foreground">
              Listed on your site&apos;s events page. Anyone can see it; signing in is
              needed to RSVP.
            </p>
          ) : null}
          {form.audience === "product" ? (
            products === null ? (
              <CourseLitInlineLoading label="Loading products…" className="py-4" />
            ) : products.length === 0 ? (
              <p className="text-sm text-muted-foreground">Create a product first.</p>
            ) : (
              <div className="space-y-2">
                <Label>Product</Label>
                <Select
                  value={form.productId}
                  onValueChange={(value) => update({ productId: value })}
                  disabled={!canWrite}
                >
                  <SelectTrigger aria-label="Product">
                    <SelectValue placeholder="Pick a product" />
                  </SelectTrigger>
                  <SelectContent>
                    {products.map((product) => (
                      <SelectItem key={product.id} value={product.id}>
                        {product.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Everyone with access to the product can attend, including through a
                  plan that includes it.
                </p>
              </div>
            )
          ) : null}
          {form.audience === "community" ? (
            plans === undefined ? (
              <CourseLitInlineLoading label="Loading community plans…" className="py-4" />
            ) : plans === null ? (
              <p className="text-sm text-muted-foreground">
                Set up your community first.
              </p>
            ) : (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  Every community member can attend. To limit it, pick the plans whose
                  members can.
                </p>
                {selectablePlans.length > 0 ? (
                  <div className="space-y-2 rounded-md border p-3">
                    {selectablePlans.map((plan) => (
                      <label
                        key={plan.id}
                        htmlFor={`event-plan-${plan.id}`}
                        className="flex items-center gap-2 text-sm"
                      >
                        <Checkbox
                          id={`event-plan-${plan.id}`}
                          checked={form.communityPlanIds.includes(plan.id)}
                          disabled={!canWrite}
                          onCheckedChange={(checked) =>
                            update({
                              communityPlanIds: toggle(
                                form.communityPlanIds,
                                plan.id,
                                checked === true,
                              ),
                            })
                          }
                        />
                        {plan.name}
                        {plan.status !== "active" ? (
                          <span className="text-xs text-muted-foreground">Archived</span>
                        ) : null}
                      </label>
                    ))}
                  </div>
                ) : null}
              </div>
            )
          ) : null}
        </CommunityCard>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {canWrite ? (
          <div className="flex justify-end gap-2">
            {event ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setForm(eventToForm(event));
                  setDescriptionVersion((value) => value + 1);
                  setError(null);
                }}
              >
                Discard changes
              </Button>
            ) : null}
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : event ? "Save changes" : "Create draft"}
            </Button>
          </div>
        ) : null}
      </form>

      {event ? <EventRsvps schoolId={schoolId} eventId={event.id} /> : null}

      <Dialog open={confirm !== null} onOpenChange={(open) => (open ? null : setConfirm(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirm === "publish"
                ? "Publish this event?"
                : confirm === "cancel"
                  ? "Cancel this event?"
                  : "Delete this event?"}
            </DialogTitle>
            <DialogDescription>
              {confirm === "publish"
                ? "Its audience will see it on your site and can RSVP. People going get reminder emails a day and an hour before it starts."
                : confirm === "cancel"
                  ? ended
                    ? "It stays listed as cancelled. It has already ended, so nobody is emailed."
                    : `Everyone who said they're going (${event?.rsvpCounts.going ?? 0}) gets an email that it's cancelled. It stays listed as cancelled. This can't be undone.`
                  : "The event and its RSVPs are deleted for good and nobody is emailed. To tell attendees, cancel the event instead."}
            </DialogDescription>
          </DialogHeader>
          {confirm === "publish" && event
            ? eventPublishWarnings(event).map((warning) => (
                <p key={warning} role="alert" className="text-sm font-medium">
                  {warning}
                </p>
              ))
            : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              {confirm === "publish" ? "Keep as draft" : "Keep event"}
            </Button>
            <Button
              variant={confirm === "publish" ? "primary" : "destructive"}
              disabled={acting}
              onClick={() => confirm && void runAction(confirm)}
            >
              {confirm === "publish"
                ? "Publish"
                : confirm === "cancel"
                  ? "Cancel event"
                  : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
