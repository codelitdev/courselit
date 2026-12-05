"use client";

import type {
  CookieCategory,
  CookieConsentSettings,
  OptionalCookieCategory,
} from "@courselit/api-contract";
import { AlertTriangle } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/codelit/button";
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
import {
  bannerCategories,
  CATEGORY_LABELS,
  CODE_CATEGORY_OPTIONS,
  type CookieBannerDraft,
  categoriesForOption,
  codeCategoryOption,
  cookieBannerPatch,
  DEFAULT_BANNER_TEXT,
  draftFromSettings,
  isValidPolicyUrl,
  sameCategories,
} from "@/lib/cookie-consent";
import { usePlanFeatures } from "@/lib/plan-features";

type CodeInjection = {
  codeInjectionHead: string;
  codeInjectionBody: string;
  codeInjectionHeadCategories: CookieCategory[];
  codeInjectionBodyCategories: CookieCategory[];
};

const EMPTY_CODE: CodeInjection = {
  codeInjectionHead: "",
  codeInjectionBody: "",
  codeInjectionHeadCategories: ["analytics", "marketing"],
  codeInjectionBodyCategories: ["analytics", "marketing"],
};

const EMPTY_BANNER: CookieBannerDraft = {
  enabled: true,
  title: "",
  description: "",
  policyUrl: "",
  categories: {
    preferences: { description: "", services: "" },
    analytics: { description: "", services: "" },
    marketing: { description: "", services: "" },
  },
};

function codePatch(saved: CodeInjection, draft: CodeInjection): Partial<CodeInjection> {
  const patch: Partial<CodeInjection> = {};
  if (saved.codeInjectionHead !== draft.codeInjectionHead)
    patch.codeInjectionHead = draft.codeInjectionHead;
  if (saved.codeInjectionBody !== draft.codeInjectionBody)
    patch.codeInjectionBody = draft.codeInjectionBody;
  if (
    !sameCategories(
      saved.codeInjectionHeadCategories,
      draft.codeInjectionHeadCategories,
    )
  )
    patch.codeInjectionHeadCategories = draft.codeInjectionHeadCategories;
  if (
    !sameCategories(
      saved.codeInjectionBodyCategories,
      draft.codeInjectionBodyCategories,
    )
  )
    patch.codeInjectionBodyCategories = draft.codeInjectionBodyCategories;
  return patch;
}

async function readError(response: Response, fallback: string): Promise<never> {
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  throw new Error(body?.message || fallback);
}

function CategorySelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: CookieCategory[];
  onChange: (value: CookieCategory[]) => void;
}) {
  const selected = codeCategoryOption(value);
  const option = CODE_CATEGORY_OPTIONS.find((item) => item.value === selected);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Cookie category</Label>
      <Select
        value={selected ?? "custom"}
        onValueChange={(next) => {
          const categories = categoriesForOption(next);
          if (categories) onChange(categories);
        }}
      >
        <SelectTrigger id={id} className="sm:max-w-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {CODE_CATEGORY_OPTIONS.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
          {selected ? null : (
            <SelectItem value="custom" disabled>
              {value.map((category) => CATEGORY_LABELS[category]).join(" and ")}
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">
        {option?.description ?? "Runs after a visitor accepts all of these categories."}
      </p>
    </div>
  );
}

export function CodeInjectionSettings() {
  const [schoolId, setSchoolId] = useState<string | null>(null);
  const [code, setCode] = useState<CodeInjection>(EMPTY_CODE);
  const [savedCode, setSavedCode] = useState<CodeInjection>(EMPTY_CODE);
  const [banner, setBanner] = useState<CookieBannerDraft>(EMPTY_BANNER);
  const [savedBanner, setSavedBanner] = useState<CookieBannerDraft>(EMPTY_BANNER);
  const [consent, setConsent] = useState<CookieConsentSettings | null>(null);
  const [saving, setSaving] = useState(false);

  // Without `code_injection` (a trial) the code runs only for the owner.
  const ownerOnly = !usePlanFeatures(schoolId).has("code_injection");

  const pendingCode = codePatch(savedCode, code);
  const pendingBanner = cookieBannerPatch(savedBanner, banner);
  const policyUrlValid = isValidPolicyUrl(banner.policyUrl);
  const changed = Object.keys(pendingCode).length > 0 || pendingBanner !== null;
  const listed = bannerCategories([
    { code: code.codeInjectionHead, categories: code.codeInjectionHeadCategories },
    { code: code.codeInjectionBody, categories: code.codeInjectionBodyCategories },
  ]);

  useEffect(() => {
    let active = true;
    void fetch("/api/v1/schools", { credentials: "include", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { items: [] }))
      .then((body: { items?: Array<{ id: string; selected?: boolean }> }) => {
        const selected = body.items?.find((item) => item.selected) ?? body.items?.[0];
        if (active && selected) setSchoolId(selected.id);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  function applyCode(next: CodeInjection) {
    setCode(next);
    setSavedCode(next);
  }

  function applyConsent(next: CookieConsentSettings) {
    setConsent(next);
    const draft = draftFromSettings(next);
    setBanner(draft);
    setSavedBanner(draft);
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
          CodeInjection | null,
          CookieConsentSettings | null,
        ]) => {
          if (!active) return;
          if (codeBody) {
            const next = { ...EMPTY_CODE, ...codeBody };
            setCode(next);
            setSavedCode(next);
          }
          if (consentBody) {
            setConsent(consentBody);
            const draft = draftFromSettings(consentBody);
            setBanner(draft);
            setSavedBanner(draft);
          }
        },
      )
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [schoolId]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!schoolId || saving || !changed || !policyUrlValid) return;
    setSaving(true);
    const headers = { "content-type": "application/json", "x-school-id": schoolId };
    try {
      if (Object.keys(pendingCode).length > 0) {
        const response = await fetch("/api/v1/school/code-injection", {
          method: "PATCH",
          credentials: "include",
          headers,
          body: JSON.stringify(pendingCode),
        });
        if (!response.ok) await readError(response, "Unable to save code injection.");
        applyCode({ ...EMPTY_CODE, ...((await response.json()) as CodeInjection) });
      }
      // The banner reloads either way: new code can change its categories
      // and revision.
      const response = pendingBanner
        ? await fetch("/api/v1/school/cookie-consent", {
            method: "PATCH",
            credentials: "include",
            headers,
            body: JSON.stringify(pendingBanner),
          })
        : await fetch("/api/v1/school/cookie-consent", {
            credentials: "include",
            cache: "no-store",
            headers: { "x-school-id": schoolId },
          });
      if (!response.ok) await readError(response, "Unable to save the cookie banner.");
      applyConsent((await response.json()) as CookieConsentSettings);
      toast.success("Code injection saved.");
    } catch (caught) {
      toast.error(
        caught instanceof Error ? caught.message : "Unable to save code injection.",
      );
    } finally {
      setSaving(false);
    }
  }

  const setCategoryText = (
    id: OptionalCookieCategory,
    key: "description" | "services",
    value: string,
  ) =>
    setBanner((current) => ({
      ...current,
      categories: {
        ...current.categories,
        [id]: { ...current.categories[id], [key]: value },
      },
    }));

  return (
    <form className="w-full space-y-8" onSubmit={(event) => void save(event)}>
      <section className="space-y-6">
        {ownerOnly ? (
          <p className="text-sm text-muted-foreground">
            During your free trial, this code runs only for you, the owner, when you're
            signed in to your site. It goes live for everyone with a paid plan.
          </p>
        ) : null}
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="website-code-head">Code Injection in &lt;head&gt;</Label>
            <Textarea
              id="website-code-head"
              rows={10}
              value={code.codeInjectionHead}
              onChange={(event) =>
                setCode({ ...code, codeInjectionHead: event.target.value })
              }
              className="w-full font-mono text-sm"
            />
          </div>
          <CategorySelect
            id="website-code-head-category"
            value={code.codeInjectionHeadCategories}
            onChange={(categories) =>
              setCode({ ...code, codeInjectionHeadCategories: categories })
            }
          />
        </div>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="website-code-body">Code Injection in &lt;body&gt;</Label>
            <Textarea
              id="website-code-body"
              rows={10}
              value={code.codeInjectionBody}
              onChange={(event) =>
                setCode({ ...code, codeInjectionBody: event.target.value })
              }
              className="w-full font-mono text-sm"
            />
          </div>
          <CategorySelect
            id="website-code-body-category"
            value={code.codeInjectionBodyCategories}
            onChange={(categories) =>
              setCode({ ...code, codeInjectionBodyCategories: categories })
            }
          />
        </div>
        <p className="text-sm text-muted-foreground">
          Mixed code? Give a snippet its own category with{" "}
          <code className="font-mono text-xs">
            &lt;script type="text/plain" data-category="analytics"&gt;
          </code>
          . Tagged snippets wait for their own category instead of the field's.
        </p>
      </section>

      <section className="space-y-6 border-t pt-6">
        <div>
          <h2 className="text-base font-semibold">Cookie banner</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Asks visitors before the code above runs. It shows only when your code needs
            consent.
          </p>
        </div>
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
            placeholder={DEFAULT_BANNER_TEXT.title}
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
            placeholder={DEFAULT_BANNER_TEXT.description}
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
                ? "What visitors read about each category your code uses."
                : "Your code doesn't use any category that needs consent yet, so no banner shows."}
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
                  placeholder={DEFAULT_BANNER_TEXT.categories[id]}
                  maxLength={1000}
                  onChange={(event) =>
                    setCategoryText(id, "description", event.target.value)
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`cookie-category-${id}-services`}>Services used</Label>
                <Input
                  id={`cookie-category-${id}-services`}
                  value={banner.categories[id].services}
                  placeholder="For example: Google Analytics, Meta Pixel"
                  maxLength={500}
                  onChange={(event) =>
                    setCategoryText(id, "services", event.target.value)
                  }
                />
              </div>
            </fieldset>
          ))}
        </div>
      </section>

      <Button
        type="submit"
        disabled={!schoolId || saving || !changed || !policyUrlValid}
      >
        {saving ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}
