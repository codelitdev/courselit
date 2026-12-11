"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";

type CheckoutMarketingBox = "ticked" | "unticked" | "hidden";

const LABEL = "Email opt-in at checkout";

export const CHECKOUT_MARKETING_BOX_OPTIONS: Array<{
  value: CheckoutMarketingBox;
  label: string;
  saved: string;
}> = [
  {
    value: "ticked",
    label: "Show it ticked",
    saved: "Buyers are subscribed unless they untick the box.",
  },
  {
    value: "unticked",
    label: "Show it unticked",
    saved: "Buyers are subscribed only when they tick the box.",
  },
  {
    value: "hidden",
    label: "Don't show it",
    saved: "Checkout no longer subscribes buyers.",
  },
];

function isBox(value: unknown): value is CheckoutMarketingBox {
  return value === "ticked" || value === "unticked" || value === "hidden";
}

/** Marketing → Settings: how checkout and the free enroll button show the
 * "Email me about other courses" box. */
export function CheckoutMarketingBoxSettings({ schoolId }: { schoolId: string | null }) {
  const [box, setBox] = useState<CheckoutMarketingBox | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!schoolId) return;
    let active = true;
    void fetch("/api/v1/schools", { credentials: "include", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { items: [] }))
      .then((body: { items?: Array<{ id: string; checkoutMarketingBox?: unknown }> }) => {
        const school = body.items?.find((item) => item.id === schoolId);
        if (active) {
          setBox(isBox(school?.checkoutMarketingBox) ? school.checkoutMarketingBox : "ticked");
        }
      })
      .catch(() => {
        if (active) setBox("ticked");
      });
    return () => {
      active = false;
    };
  }, [schoolId]);

  async function save(value: CheckoutMarketingBox) {
    if (!schoolId || saving || value === box) return;
    const previous = box;
    setSaving(true);
    setBox(value);
    try {
      const response = await fetch(`/api/v1/schools/${encodeURIComponent(schoolId)}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "content-type": "application/json", "x-school-id": schoolId },
        body: JSON.stringify({ checkoutMarketingBox: value }),
      });
      if (!response.ok) throw new Error();
      toast.success(
        CHECKOUT_MARKETING_BOX_OPTIONS.find((option) => option.value === value)!.saved,
      );
    } catch {
      setBox(previous);
      toast.error("Unable to save the setting.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 p-6 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium leading-none">{LABEL}</p>
          <p className="text-sm text-muted-foreground">
            Checkout and the enroll button of free courses show an{" "}
            <span className="font-medium">Email me about other courses</span> box. Ticked
            by default, buyers are subscribed unless they untick it, which EU and UK rules
            allow for your own customers. Unticked, only buyers who tick it are
            subscribed. Unticking never unsubscribes anyone.
          </p>
        </div>
        <Select
          value={box ?? undefined}
          disabled={!schoolId || box === null || saving}
          onValueChange={(value) => {
            if (isBox(value)) void save(value);
          }}
        >
          <SelectTrigger className="w-48 shrink-0" aria-label={LABEL}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CHECKOUT_MARKETING_BOX_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </CardContent>
    </Card>
  );
}
