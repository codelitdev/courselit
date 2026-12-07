"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import {
  type ChecklistKey,
  checklistItemHref,
  pageEditorHref,
  pickHomePage,
  pickLegalPage,
} from "./checklist-model";
import { useOnboarding } from "./use-onboarding";

async function fetchPages() {
  const response = await fetch("/api/v1/school/website/pages", {
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok) throw new Error("pages");
  const body = (await response.json()) as {
    items?: Array<{ id: string; slug: string; status: string; kind?: string }>;
  };
  return (body.items ?? []).filter((p) => p.kind !== "blog");
}

/**
 * Opens a checklist item's admin page, shared by the Onboarding checklist and
 * the Overview's "Next step" card. `returnTo` is where the page editor goes
 * back to for the website-page items.
 */
export function useChecklistAction(returnTo: string) {
  const router = useRouter();
  const { update } = useOnboarding();
  const [busy, setBusy] = useState<ChecklistKey | null>(null);

  const go = useCallback(
    async (key: ChecklistKey) => {
      const href = checklistItemHref(key);
      if (href) {
        router.push(href);
        return;
      }
      setBusy(key);
      try {
        const pages = await fetchPages();
        const page = key === "home" ? pickHomePage(pages) : pickLegalPage(pages);
        if (!page) {
          router.push("/website/pages");
          return;
        }
        if (key === "home") await update({ markDone: ["home"] });
        router.push(pageEditorHref(page.id, returnTo));
      } catch {
        toast.error("Could not open the page editor. Try again.");
      } finally {
        setBusy(null);
      }
    },
    [returnTo, router, update],
  );

  return { go, busy };
}
