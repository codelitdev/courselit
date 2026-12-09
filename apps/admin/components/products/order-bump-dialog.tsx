"use client";

import { Save, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import type { PlanOrderBump } from "@courselit/api-contract";
import {
  ORDER_BUMP_DESCRIPTION_MAX_LENGTH,
  ORDER_BUMP_HEADLINE_MAX_LENGTH,
} from "@courselit/api-contract/order-bump";
import {
  formatMoney,
  majorToMinor,
  minorToMajor,
  priceDecimals,
} from "@courselit/api-contract/money";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import { Switch } from "@/components/ui/codelit/switch";
import { Textarea } from "@/components/ui/codelit/textarea";
import { defaultOrderBumpHeadline, orderBumpUnavailableText } from "@/lib/order-bump";
import type { IncludableProduct } from "./included-products-picker";
import { getCurrencySymbol, MoneyInput, type PlanRequest } from "./payment-plan-dialog";
import type { School, StorefrontPlan } from "./product-types";

/**
 * Sets up the one add-on a learner can tick at checkout for a one-time plan:
 * another product, an optional special price and the creator's own copy.
 */
export function OrderBumpDialog({
  plan,
  open,
  orderBumpPath,
  school,
  request,
  excludeProductId,
  onOpenChange,
  onSaved,
}: {
  plan: StorefrontPlan | null;
  open: boolean;
  orderBumpPath: (planId: string) => string;
  school: School;
  request: PlanRequest;
  /** The product the plan sells, which can't be its own add-on. */
  excludeProductId?: string;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void> | void;
}) {
  const currency = school.currency || "USD";
  const existing = plan?.orderBump ?? null;
  const [productId, setProductId] = useState("");
  const [special, setSpecial] = useState("");
  const [headline, setHeadline] = useState("");
  const [description, setDescription] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [products, setProducts] = useState<IncludableProduct[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [busy, setBusy] = useState<"save" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setProductId(existing?.addOnProductId ?? "");
    setSpecial(
      existing?.specialAmountMinor
        ? minorToMajor(existing.specialAmountMinor, currency).toFixed(
            priceDecimals(currency),
          )
        : "",
    );
    setHeadline(existing?.headline ?? "");
    setDescription(existing?.description ?? "");
    setEnabled(existing?.enabled ?? true);
    setError(null);
  }, [open, existing, currency]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setProductsLoading(true);
    void (async () => {
      const items: IncludableProduct[] = [];
      let cursor: string | null = null;
      do {
        const query = new URLSearchParams({ limit: "50" });
        if (cursor) query.set("cursor", cursor);
        const page = await request<{
          items?: IncludableProduct[];
          nextCursor?: string | null;
        }>(`/api/v1/products?${query}`);
        items.push(...(page.items ?? []));
        cursor = page.nextCursor ?? null;
      } while (cursor);
      return items;
    })()
      .then((items) => {
        if (active) setProducts(items);
      })
      .catch(() => {
        if (active) setError("Couldn't load your products.");
      })
      .finally(() => {
        if (active) setProductsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, request]);

  // Live products other than the one being bought, plus the current add-on
  // so an offer on a product that went back to draft can still be changed.
  const choices = products.filter(
    (product) =>
      product.id !== excludeProductId &&
      (product.kind === "course" || product.kind === "download") &&
      (product.status === "published" || product.id === existing?.addOnProductId),
  );
  const chosen = choices.find((product) => product.id === productId);
  const unavailable = existing
    ? orderBumpUnavailableText(existing.unavailableReason)
    : null;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!plan || busy) return;
    if (!productId) {
      setError("Pick a product to offer.");
      return;
    }
    let specialAmountMinor: number | null = null;
    if (special.trim()) {
      specialAmountMinor = majorToMinor(Number(special), currency);
      if (!specialAmountMinor) {
        setError("Enter a special price above zero, or leave it empty.");
        return;
      }
    }
    setBusy("save");
    setError(null);
    try {
      await request<PlanOrderBump>(orderBumpPath(plan.id), {
        method: "PUT",
        body: JSON.stringify({
          addOnProductId: productId,
          specialAmountMinor,
          headline: headline.trim() || null,
          description: description.trim() || null,
          enabled,
        }),
      });
      await onSaved();
      onOpenChange(false);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Unable to save the order bump.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!plan || busy) return;
    setBusy("remove");
    setError(null);
    try {
      await request(orderBumpPath(plan.id), { method: "DELETE" });
      await onSaved();
      onOpenChange(false);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Unable to remove the order bump.",
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={(event) => void save(event)} className="space-y-5">
          <DialogHeader>
            <DialogTitle>Order bump</DialogTitle>
            <DialogDescription>
              Offer one more product at checkout for “{plan?.name}”. Learners tick a box
              to add it, and pay for both at once.
            </DialogDescription>
          </DialogHeader>

          {unavailable ? (
            <p className="rounded-md bg-muted px-3 py-2 text-sm" role="status">
              {unavailable}
            </p>
          ) : null}

          <div className="space-y-2">
            <Label htmlFor="order-bump-product">Product to offer</Label>
            <Select value={productId} onValueChange={setProductId}>
              <SelectTrigger id="order-bump-product" disabled={productsLoading}>
                <SelectValue
                  placeholder={productsLoading ? "Loading products…" : "Pick a product"}
                />
              </SelectTrigger>
              <SelectContent>
                {choices.map((product) => (
                  <SelectItem key={product.id} value={product.id}>
                    {product.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {!productsLoading && choices.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                You need another live product with a one-time plan to offer.
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label htmlFor="order-bump-price">Special price (optional)</Label>
            <MoneyInput
              id="order-bump-price"
              symbol={getCurrencySymbol(currency)}
              currency={currency}
              value={special}
              onChange={setSpecial}
              placeholder="Special price"
            />
            <p className="text-sm text-muted-foreground">
              {existing?.listAmountMinor && existing.addOnProductId === productId
                ? `Leave empty to charge its usual ${formatMoney(existing.listAmountMinor, currency)}.`
                : "Leave empty to charge the product's one-time price."}
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="order-bump-headline">Headline (optional)</Label>
            <Input
              id="order-bump-headline"
              value={headline}
              maxLength={ORDER_BUMP_HEADLINE_MAX_LENGTH}
              onChange={(event) => setHeadline(event.target.value)}
              placeholder={defaultOrderBumpHeadline(
                school.locale,
                chosen?.title ?? "the product",
              )}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="order-bump-description">Description (optional)</Label>
            <Textarea
              id="order-bump-description"
              value={description}
              maxLength={ORDER_BUMP_DESCRIPTION_MAX_LENGTH}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Why it's worth adding, in a sentence or two."
              rows={3}
            />
            <p className="text-sm text-muted-foreground">
              Learners see your headline and description as you write them.
            </p>
          </div>

          <div className="flex items-center justify-between gap-4 rounded-md border px-3 py-2.5">
            <Label htmlFor="order-bump-enabled" className="font-normal">
              Show this offer at checkout
            </Label>
            <Switch
              id="order-bump-enabled"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>

          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}

          <DialogFooter className="gap-2 sm:justify-between">
            {existing ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => void remove()}
                disabled={busy !== null}
              >
                <Trash2 /> {busy === "remove" ? "Removing…" : "Remove"}
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" disabled={busy !== null || productsLoading}>
              <Save /> {busy === "save" ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
