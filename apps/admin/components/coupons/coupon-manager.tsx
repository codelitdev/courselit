"use client";

import { Badge } from "@codelitdev/design-system";
import { formatMoney } from "@courselit/api-contract/money";
import { Copy, Pencil, Plus, TicketPercent, Trash2 } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { CourseLitInlineLoading, CourseLitLoading } from "@/components/loading";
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import {
  COUPON_STATE_LABELS,
  type Coupon,
  type CouponField,
  type CouponForm,
  type CouponFormErrors,
  couponFieldsOf,
  couponApiError,
  couponToForm,
  describeDiscount,
  EMPTY_COUPON_FORM,
  formToBody,
} from "@/lib/coupons";
import { schoolRequest } from "@/lib/school-api";
import { storefrontUrl } from "@/lib/storefront-url";

type Target = {
  type: "product" | "community";
  id: string;
  title: string;
  plans: Array<{ id: string; name: string; status: string }>;
};

const STATE_VARIANT: Record<
  Coupon["state"],
  "success" | "neutral" | "warning" | "outline"
> = {
  active: "success",
  scheduled: "neutral",
  expired: "outline",
  used_up: "warning",
  disabled: "outline",
};

async function loadAll<T>(schoolId: string, path: string): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 10; page += 1) {
    const query = new URLSearchParams({ limit: "50" });
    if (cursor) query.set("cursor", cursor);
    const result = await schoolRequest<{ items?: T[]; nextCursor?: string | null }>(
      schoolId,
      `${path}?${query.toString()}`,
    );
    if (!result.ok || !result.body) break;
    items.push(...(result.body.items ?? []));
    cursor = result.body.nextCursor ?? null;
    if (!cursor) break;
  }
  return items;
}

/** Everything a code can be limited to: products and the community, with their plans. */
async function loadTargets(schoolId: string): Promise<Target[]> {
  const [products, communities] = await Promise.all([
    loadAll<{ id: string; title: string }>(schoolId, "/api/v1/products"),
    // A school has at most one community.
    schoolRequest<{ id: string; name: string }>(schoolId, "/api/v1/community").then(
      (result) => (result.ok && result.body ? [result.body] : []),
    ),
  ]);
  const plansFor = async (path: string) => {
    const result = await schoolRequest<{
      items?: Array<{ id: string; name: string; status: string; kind: string }>;
    }>(schoolId, path);
    return (result.body?.items ?? []).filter(
      (plan) => plan.status === "active" && plan.kind !== "free",
    );
  };
  return Promise.all([
    ...products.map(async (product) => ({
      type: "product" as const,
      id: product.id,
      title: product.title,
      plans: await plansFor(`/api/v1/products/${encodeURIComponent(product.id)}/plans`),
    })),
    ...communities.map(async (community) => ({
      type: "community" as const,
      id: community.id,
      title: community.name,
      plans: await plansFor(
        `/api/v1/communities/${encodeURIComponent(community.id)}/plans`,
      ),
    })),
  ]);
}

function toggle(list: string[], id: string, on: boolean): string[] {
  return on ? [...new Set([...list, id])] : list.filter((item) => item !== id);
}

function TargetPicker({
  targets,
  form,
  onChange,
}: {
  targets: Target[] | null;
  form: CouponForm;
  onChange: (next: Partial<CouponForm>) => void;
}) {
  if (!targets) return <CourseLitInlineLoading label="Loading products…" className="py-6" />;
  const sellable = targets.filter((target) => target.plans.length > 0);
  if (sellable.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No products or communities have paid plans yet.
      </p>
    );
  }
  return (
    <div className="max-h-64 space-y-3 overflow-y-auto rounded-md border p-3">
      {sellable.map((target) => {
        const listKey = target.type === "product" ? "productIds" : "communityIds";
        const wholeSelected = form[listKey].includes(target.id);
        return (
          <div key={`${target.type}-${target.id}`} className="space-y-2">
            <label
              htmlFor={`coupon-target-${target.type}-${target.id}`}
              className="flex items-center gap-2 text-sm font-medium"
            >
              <Checkbox
                id={`coupon-target-${target.type}-${target.id}`}
                checked={wholeSelected}
                onCheckedChange={(checked) =>
                  onChange({
                    [listKey]: toggle(form[listKey], target.id, checked === true),
                  })
                }
              />
              {target.title}
              <span className="text-xs font-normal text-muted-foreground">
                {target.type === "product" ? "All plans" : "Community, all plans"}
              </span>
            </label>
            {!wholeSelected && target.plans.length > 1 ? (
              <div className="ml-7 space-y-1">
                {target.plans.map((plan) => (
                  <label
                    htmlFor={`coupon-plan-${plan.id}`}
                    key={plan.id}
                    className="flex items-center gap-2 text-sm"
                  >
                    <Checkbox
                      id={`coupon-plan-${plan.id}`}
                      checked={form.planIds.includes(plan.id)}
                      onCheckedChange={(checked) =>
                        onChange({
                          planIds: toggle(form.planIds, plan.id, checked === true),
                        })
                      }
                    />
                    {plan.name}
                  </label>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function CouponDialog({
  open,
  editing,
  schoolId,
  currency,
  targets,
  onNeedTargets,
  onClose,
  onSaved,
}: {
  open: boolean;
  editing: Coupon | null;
  schoolId: string;
  currency: string;
  targets: Target[] | null;
  onNeedTargets: () => void;
  onClose: () => void;
  onSaved: (coupon: Coupon) => void;
}) {
  const [form, setForm] = useState<CouponForm>(EMPTY_COUPON_FORM);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<CouponFormErrors>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(editing ? couponToForm(editing, currency) : EMPTY_COUPON_FORM);
    setError(null);
    setFieldErrors({});
  }, [currency, editing, open]);

  useEffect(() => {
    if (open && form.appliesTo === "selected") onNeedTargets();
  }, [form.appliesTo, onNeedTargets, open]);

  const update = (next: Partial<CouponForm>) => {
    setForm((current) => ({ ...current, ...next }));
    const touched = couponFieldsOf(next);
    setFieldErrors((current) =>
      touched.some((field) => field in current)
        ? Object.fromEntries(
            Object.entries(current).filter(([field]) => !touched.includes(field as CouponField)),
          )
        : current,
    );
  };
  const fieldError = (field: CouponField, id: string) =>
    fieldErrors[field] ? (
      <p id={id} className="text-sm text-destructive">
        {fieldErrors[field]}
      </p>
    ) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const checked = formToBody(form, currency, { creating: !editing });
    if (!checked.ok) {
      setFieldErrors(checked.errors);
      setError(null);
      return;
    }
    setSaving(true);
    setError(null);
    setFieldErrors({});
    const result = await schoolRequest<Coupon>(
      schoolId,
      editing ? `/api/v1/coupons/${encodeURIComponent(editing.id)}` : "/api/v1/coupons",
      { method: editing ? "PATCH" : "POST", body: checked.body },
    );
    setSaving(false);
    if (!result.ok || !result.body) {
      setError(
        result.status === 403
          ? "You don't have permission to manage discount codes."
          : couponApiError(result.body, "Unable to save this code."),
      );
      return;
    }
    onSaved(result.body);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="space-y-5">
          <DialogHeader>
            <DialogTitle>
              {editing ? `Edit ${editing.code}` : "New discount code"}
            </DialogTitle>
            <DialogDescription>
              Learners type the code at checkout. CourseLit works out the price and
              sends it to your payment gateway.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <Label htmlFor="coupon-code">Code</Label>
            <Input
              id="coupon-code"
              value={form.code}
              onChange={(event) => update({ code: event.target.value.toUpperCase() })}
              placeholder="LAUNCH20"
              maxLength={40}
              autoComplete="off"
              aria-invalid={fieldErrors.code ? true : undefined}
              aria-describedby={fieldErrors.code ? "coupon-code-error" : undefined}
            />
            {fieldError("code", "coupon-code-error")}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="coupon-discount-type">Discount</Label>
              <Select
                value={form.discountType}
                onValueChange={(value) =>
                  update({ discountType: value as CouponForm["discountType"] })
                }
              >
                <SelectTrigger id="coupon-discount-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="percent">Percentage</SelectItem>
                  <SelectItem value="fixed">Fixed amount ({currency})</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="coupon-value">
                {form.discountType === "percent"
                  ? "Percent off"
                  : `Amount off (${currency})`}
              </Label>
              <Input
                id="coupon-value"
                inputMode="decimal"
                value={
                  form.discountType === "percent" ? form.percentOff : form.amountOff
                }
                onChange={(event) =>
                  update(
                    form.discountType === "percent"
                      ? { percentOff: event.target.value }
                      : { amountOff: event.target.value },
                  )
                }
                placeholder={form.discountType === "percent" ? "20" : "10"}
                aria-invalid={fieldErrors.value ? true : undefined}
                aria-describedby={fieldErrors.value ? "coupon-value-error" : undefined}
              />
              {fieldError("value", "coupon-value-error")}
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="coupon-applies-to">Applies to</Label>
            <Select
              value={form.appliesTo}
              onValueChange={(value) =>
                update({ appliesTo: value as CouponForm["appliesTo"] })
              }
            >
              <SelectTrigger id="coupon-applies-to">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Every paid plan</SelectItem>
                <SelectItem value="selected">
                  Chosen products, communities or plans
                </SelectItem>
              </SelectContent>
            </Select>
            {form.appliesTo === "selected" ? (
              <TargetPicker targets={targets} form={form} onChange={update} />
            ) : null}
            {fieldError("targets", "coupon-targets-error")}
          </div>

          <div className="space-y-2">
            <Label htmlFor="coupon-duration">Subscriptions and payment plans</Label>
            <div className="grid gap-4 sm:grid-cols-2">
              <Select
                value={form.duration}
                onValueChange={(value) =>
                  update({ duration: value as CouponForm["duration"] })
                }
              >
                <SelectTrigger id="coupon-duration">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="once">First payment only</SelectItem>
                  <SelectItem value="repeating">A number of payments</SelectItem>
                  <SelectItem value="forever">Every payment</SelectItem>
                </SelectContent>
              </Select>
              {form.duration === "repeating" ? (
                <Input
                  aria-label="Payments discounted"
                  inputMode="numeric"
                  value={form.durationPayments}
                  onChange={(event) => update({ durationPayments: event.target.value })}
                  placeholder="Payments, e.g. 3"
                  aria-invalid={fieldErrors.durationPayments ? true : undefined}
                  aria-describedby={
                    fieldErrors.durationPayments ? "coupon-duration-error" : undefined
                  }
                />
              ) : null}
            </div>
            {fieldError("durationPayments", "coupon-duration-error")}
            <p className="text-xs text-muted-foreground">
              One-time plans have a single payment. With Razorpay, only codes that
              discount every payment work on subscriptions and payment plans.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="coupon-starts">Starts (optional)</Label>
              <Input
                id="coupon-starts"
                type="datetime-local"
                value={form.startsAt}
                onChange={(event) => update({ startsAt: event.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="coupon-ends">Ends (optional)</Label>
              <Input
                id="coupon-ends"
                type="datetime-local"
                value={form.endsAt}
                onChange={(event) => update({ endsAt: event.target.value })}
                aria-invalid={fieldErrors.endsAt ? true : undefined}
                aria-describedby={fieldErrors.endsAt ? "coupon-ends-error" : undefined}
              />
              {fieldError("endsAt", "coupon-ends-error")}
            </div>
            <div className="space-y-2">
              <Label htmlFor="coupon-max">Total uses (optional)</Label>
              <Input
                id="coupon-max"
                inputMode="numeric"
                value={form.maxRedemptions}
                onChange={(event) => update({ maxRedemptions: event.target.value })}
                placeholder="Unlimited"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="coupon-max-customer">Uses per learner (optional)</Label>
              <Input
                id="coupon-max-customer"
                inputMode="numeric"
                value={form.maxRedemptionsPerCustomer}
                onChange={(event) =>
                  update({ maxRedemptionsPerCustomer: event.target.value })
                }
                placeholder="Unlimited"
              />
            </div>
          </div>
          {fieldError("limits", "coupon-limits-error")}
          <p className="text-xs text-muted-foreground">
            A use counts only once a payment succeeds, so abandoned checkouts don't use
            up a code.
          </p>

          <label htmlFor="coupon-enabled" className="flex items-center gap-2 text-sm">
            <Checkbox
              id="coupon-enabled"
              checked={form.status === "active"}
              onCheckedChange={(checked) =>
                update({ status: checked === true ? "active" : "disabled" })
              }
            />
            Learners can use this code
          </label>

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : editing ? "Save changes" : "Create code"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CouponManager({
  schoolId,
  currency,
  storefrontOrigin,
  canManage,
}: {
  schoolId: string;
  currency: string;
  storefrontOrigin: string | null;
  canManage: boolean;
}) {
  const [coupons, setCoupons] = useState<Coupon[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Coupon | null>(null);
  const [deleting, setDeleting] = useState<Coupon | null>(null);
  const [targets, setTargets] = useState<Target[] | null>(null);
  const [targetsRequested, setTargetsRequested] = useState(false);

  useEffect(() => {
    let active = true;
    void schoolRequest<{ items?: Coupon[] }>(schoolId, "/api/v1/coupons").then(
      (result) => {
        if (!active) return;
        if (!result.ok) {
          setError(
            result.status === 403
              ? "You don't have permission to see discount codes."
              : "Unable to load discount codes.",
          );
          setCoupons([]);
          return;
        }
        setCoupons(result.body?.items ?? []);
      },
    );
    return () => {
      active = false;
    };
  }, [schoolId]);

  const needTargets = useCallback(() => setTargetsRequested(true), []);
  useEffect(() => {
    if (!targetsRequested || targets) return;
    void loadTargets(schoolId).then(setTargets);
  }, [schoolId, targets, targetsRequested]);

  const titleFor = (coupon: Coupon): string => {
    if (coupon.appliesTo === "all") return "Every paid plan";
    const count =
      coupon.productIds.length + coupon.communityIds.length + coupon.planIds.length;
    if (targets) {
      const names = [
        ...targets
          .filter((target) =>
            (target.type === "product"
              ? coupon.productIds
              : coupon.communityIds
            ).includes(target.id),
          )
          .map((target) => target.title),
        ...targets.flatMap((target) =>
          target.plans
            .filter((plan) => coupon.planIds.includes(plan.id))
            .map((plan) => `${target.title}: ${plan.name}`),
        ),
      ];
      if (names.length > 0) return names.join(", ");
    }
    return `${count} selected`;
  };

  useEffect(() => {
    if (coupons?.some((coupon) => coupon.appliesTo === "selected"))
      setTargetsRequested(true);
  }, [coupons]);

  async function copyLink(coupon: Coupon) {
    const url = storefrontUrl(
      `/checkout?coupon=${encodeURIComponent(coupon.code)}`,
      storefrontOrigin,
    );
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied. It applies the code at checkout.");
    } catch {
      toast.error("Unable to copy the link.");
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    const result = await schoolRequest<{ id: string }>(
      schoolId,
      `/api/v1/coupons/${encodeURIComponent(deleting.id)}`,
      { method: "DELETE" },
    );
    if (!result.ok) {
      toast.error("Unable to delete this code.");
      return;
    }
    setCoupons(
      (current) => current?.filter((coupon) => coupon.id !== deleting.id) ?? null,
    );
    toast.success(`${deleting.code} deleted.`);
    setDeleting(null);
  }

  const format = (amountMinor: number, code: string) => formatMoney(amountMinor, code);

  return (
    <div className="space-y-6">
      {canManage ? (
        <div className="flex justify-end">
          <Button
            onClick={() => {
              setEditing(null);
              setDialogOpen(true);
            }}
          >
            <Plus className="size-4" />
            New code
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {coupons === null ? (
        <CourseLitLoading label="Loading discount codes…" className="py-12" />
      ) : coupons.length === 0 && !error ? (
        <EmptyState
          icon={TicketPercent}
          title="No discount codes yet"
          description="Create a code for a launch, a holiday sale or a partner deal."
        />
      ) : coupons.length > 0 ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Code</TableHead>
              <TableHead>Discount</TableHead>
              <TableHead>Applies to</TableHead>
              <TableHead>Uses</TableHead>
              <TableHead>Revenue</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {coupons.map((coupon) => (
              <TableRow key={coupon.id}>
                <TableCell>
                  <div className="flex flex-col items-start gap-1">
                    <code className="font-mono text-sm font-semibold">
                      {coupon.code}
                    </code>
                    <Badge variant={STATE_VARIANT[coupon.state]}>
                      {COUPON_STATE_LABELS[coupon.state]}
                    </Badge>
                  </div>
                </TableCell>
                <TableCell>
                  {describeDiscount(coupon, format, currency)}
                  {coupon.endsAt ? (
                    <div className="text-xs text-muted-foreground">
                      Ends {new Date(coupon.endsAt).toLocaleString()}
                    </div>
                  ) : null}
                </TableCell>
                <TableCell className="max-w-56">{titleFor(coupon)}</TableCell>
                <TableCell className="whitespace-nowrap">
                  {coupon.redemptions}
                  {coupon.maxRedemptions !== null ? ` / ${coupon.maxRedemptions}` : ""}
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {format(coupon.revenueMinor, currency)}
                  {coupon.discountGivenMinor > 0 ? (
                    <div className="text-xs text-muted-foreground">
                      {format(coupon.discountGivenMinor, currency)} discounted
                    </div>
                  ) : null}
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    {storefrontOrigin ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Copy checkout link for ${coupon.code}`}
                        title="Copy link that applies this code"
                        onClick={() => void copyLink(coupon)}
                      >
                        <Copy className="size-4" />
                      </Button>
                    ) : null}
                    {canManage ? (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Edit ${coupon.code}`}
                          onClick={() => {
                            setEditing(coupon);
                            setDialogOpen(true);
                          }}
                        >
                          <Pencil className="size-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Delete ${coupon.code}`}
                          onClick={() => setDeleting(coupon)}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </>
                    ) : null}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}

      <CouponDialog
        open={dialogOpen}
        editing={editing}
        schoolId={schoolId}
        currency={currency}
        targets={targets}
        onNeedTargets={needTargets}
        onClose={() => setDialogOpen(false)}
        onSaved={(saved) => {
          setCoupons((current) => {
            const list = current ?? [];
            return list.some((coupon) => coupon.id === saved.id)
              ? list.map((coupon) => (coupon.id === saved.id ? saved : coupon))
              : [saved, ...list];
          });
          setDialogOpen(false);
          toast.success(editing ? `${saved.code} saved.` : `${saved.code} created.`);
        }}
      />

      <Dialog
        open={Boolean(deleting)}
        onOpenChange={(open) => (open ? null : setDeleting(null))}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {deleting?.code}?</DialogTitle>
            <DialogDescription>
              Learners can no longer use it. Past purchases keep the code and the
              discount on their payments and invoices, but its use count is lost. To
              stop a code and keep its numbers, edit it and turn it off instead.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => void confirmDelete()}>
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
