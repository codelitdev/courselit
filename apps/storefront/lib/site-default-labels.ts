import type { WidgetInstance } from "@frontlit/page-builder/models";

/**
 * The labels CourseLit writes into a new school's header, footer and sales
 * pages (DEFAULT_SHARED_WIDGETS and the sales-page template in
 * apps/api/src/website.ts). They are stored in English as editable school
 * content, so a school that switches language would keep English chrome.
 * A label still equal to its English default is shown in the school's
 * language; anything the school edited is left as typed.
 */
export type SiteDefaultLabel =
  | "join"
  | "products"
  | "blog"
  | "resources"
  | "legal"
  | "termsOfUse"
  | "privacyPolicy"
  | "curriculum";

export const SITE_DEFAULT_LABELS: Record<SiteDefaultLabel, string> = {
  join: "Join",
  products: "Products",
  blog: "Blog",
  resources: "Resources",
  legal: "Legal",
  termsOfUse: "Terms of use",
  privacyPolicy: "Privacy policy",
  curriculum: "Curriculum",
};

/** Default link and column ids, and the label each one starts with. */
const DEFAULT_IDS: Record<string, SiteDefaultLabel> = {
  "courselit-header-products": "products",
  "courselit-header-blog": "blog",
  "courselit-footer-resources": "resources",
  "courselit-footer-blog": "blog",
  "courselit-footer-legal": "legal",
  "courselit-footer-terms": "termsOfUse",
  "courselit-footer-privacy": "privacyPolicy",
};

type Translate = (key: `layout.siteDefaults.${SiteDefaultLabel}`) => string;

function translated(
  t: Translate,
  key: SiteDefaultLabel | undefined,
  value: unknown,
): string | undefined {
  if (!key || value !== SITE_DEFAULT_LABELS[key]) return undefined;
  return t(`layout.siteDefaults.${key}`);
}

type Labelled = { id?: string; label?: string; title?: string };

function withLabel<T extends Labelled>(item: T, t: Translate): T {
  const key = item.id ? DEFAULT_IDS[item.id] : undefined;
  const label = translated(t, key, item.label);
  const title = translated(t, key, item.title);
  if (!label && !title) return item;
  return { ...item, ...(label ? { label } : {}), ...(title ? { title } : {}) };
}

/** The instance with its untouched default labels in the school's language. */
export function translateSiteDefaults(instance: WidgetInstance, t: Translate): WidgetInstance {
  const settings = (instance.settings ?? {}) as Record<string, unknown>;
  if (instance.name === "header") {
    const ctaLabel =
      settings.ctaHref === "/join" ? translated(t, "join", settings.ctaLabel) : undefined;
    const links = Array.isArray(settings.links)
      ? (settings.links as Labelled[]).map((link) => withLabel(link, t))
      : settings.links;
    return {
      ...instance,
      settings: { ...settings, links, ...(ctaLabel ? { ctaLabel } : {}) },
    };
  }
  if (instance.name === "footer" && Array.isArray(settings.columns)) {
    const columns = (settings.columns as Array<Labelled & { links?: Labelled[] }>).map(
      (column) => ({
        ...withLabel(column, t),
        ...(Array.isArray(column.links)
          ? { links: column.links.map((link) => withLabel(link, t)) }
          : {}),
      }),
    );
    return { ...instance, settings: { ...settings, columns } };
  }
  if (instance.name === "courselit-product-curriculum") {
    const title = translated(t, "curriculum", settings.title);
    return title ? { ...instance, settings: { ...settings, title } } : instance;
  }
  return instance;
}
