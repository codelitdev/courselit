"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment } from "react";
import {
  type BreadcrumbItem as BreadcrumbItemType,
  useBreadcrumbItems,
} from "@/components/layout/breadcrumb-context";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";

export function getFallbackBreadcrumbs(pathname: string): BreadcrumbItemType[] {
  if (!pathname || pathname === "/" || pathname === "") {
    return [{ label: "Overview" }];
  }

  const clean = pathname.replace(/\/+$/, "");

  // Products routes:
  // /products
  // /products/new
  // /products/:productId
  // /products/:productId/content
  // /products/:productId/content/section/:sectionId/lesson
  // /products/:productId/manage
  if (clean === "/products") {
    return [{ label: "Products" }];
  }
  if (clean === "/products/new") {
    return [{ label: "Products", href: "/products" }, { label: "New Product" }];
  }
  if (clean.startsWith("/products/")) {
    const parts = clean.split("/").filter(Boolean);
    const productId = parts[1];
    const productRoot = `/products/${productId}`;
    const crumbs: BreadcrumbItemType[] = [{ label: "Products", href: "/products" }];

    if (parts.length === 2) {
      crumbs.push({ label: "Product" });
      return crumbs;
    }

    crumbs.push({ label: "Product", href: productRoot });

    if (parts[2] === "content") {
      const contentRoot = `${productRoot}/content`;
      if (parts.length === 3) {
        crumbs.push({ label: "Content" });
        return crumbs;
      }
      crumbs.push({ label: "Content", href: contentRoot });

      // Sections are edited inline on Content; only their lessons have
      // pages of their own.
      if (parts[3] === "section" && parts[5] === "lesson") {
        crumbs.push({ label: "Lesson" });
        return crumbs;
      }
    } else if (parts[2] === "customers") {
      crumbs.push({ label: "Customers" });
      return crumbs;
    } else if (parts[2] === "manage") {
      const manageRoot = `${productRoot}/manage`;
      if (parts.length === 3) {
        crumbs.push({ label: "Settings" });
        return crumbs;
      }
      crumbs.push({ label: "Settings", href: manageRoot });
    }
    return crumbs;
  }

  // Community routes:
  // /community
  // /community/:id
  // /community/:id/manage
  if (clean === "/communities" || clean === "/community") {
    return [{ label: "Community" }];
  }
  if (clean === "/community/spaces") {
    return [{ label: "Community", href: "/community" }, { label: "Spaces" }];
  }
  if (clean === "/community/posts") {
    return [{ label: "Community", href: "/community" }, { label: "Posts" }];
  }
  if (clean === "/community/new" || clean === "/communities/new") {
    return [{ label: "Community", href: "/community" }];
  }
  if (clean === "/community/memberships" || clean === "/community/manage/memberships") {
    return [{ label: "Community", href: "/community" }, { label: "Members" }];
  }
  if (clean === "/community/setup") {
    return [{ label: "Community", href: "/community" }, { label: "Set up" }];
  }
  if (clean === "/community/reports" || clean === "/community/manage/reports") {
    return [{ label: "Community", href: "/community" }, { label: "Reports" }];
  }
  if (clean === "/community/analytics") {
    return [{ label: "Community", href: "/community" }, { label: "Analytics" }];
  }

  // Contacts
  if (clean === "/contacts") {
    return [{ label: "Contacts" }];
  }
  if (clean === "/contacts/tags") {
    return [{ label: "Contacts", href: "/contacts" }, { label: "Tags" }];
  }
  if (clean.startsWith("/contacts/")) {
    return [{ label: "Contacts", href: "/contacts" }, { label: "Contact Details" }];
  }

  // Certificates
  if (clean.startsWith("/certificates")) {
    return [{ label: "Certificates" }];
  }

  if (clean === "/support") {
    return [{ label: "Support" }];
  }

  // Media
  if (clean.startsWith("/media")) {
    return [{ label: "Media" }];
  }

  // Website / Settings
  if (clean === "/website") {
    return [{ label: "Website", href: "/website/pages" }];
  }
  if (clean === "/website/pages") {
    return [{ label: "Website", href: "/website/pages" }, { label: "Pages" }];
  }
  if (clean === "/website/blogs") {
    return [{ label: "Website", href: "/website/pages" }, { label: "Blogs" }];
  }
  if (
    clean === "/website/settings/branding" ||
    clean === "/website/settings/code-injection"
  ) {
    return [
      { label: "Website", href: "/website/pages" },
      { label: "Settings", href: "/website/settings/branding" },
      { label: clean.endsWith("/branding") ? "Branding" : "Code injection" },
    ];
  }
  if (clean === "/website/settings") {
    return [{ label: "Website", href: "/website/pages" }, { label: "Settings" }];
  }
  if (clean === "/marketing") {
    return [{ label: "Marketing" }];
  }
  if (
    clean === "/marketing/broadcasts" ||
    clean === "/marketing/sequences" ||
    clean === "/marketing/templates"
  ) {
    const tab = clean.split("/")[2];
    const tabLabels: Record<string, string> = {
      broadcasts: "Broadcasts",
      sequences: "Sequences",
      templates: "Templates",
    };
    return [{ label: "Marketing", href: "/marketing/broadcasts" }, { label: tabLabels[tab] }];
  }
  if (/^\/marketing\/sequences\/[^/]+\/edit$/.test(clean)) {
    return [
      { label: "Marketing", href: "/marketing/broadcasts" },
      { label: "Sequences", href: "/marketing/sequences" },
      { label: "Sequence" },
    ];
  }
  if (clean === "/marketing/settings") {
    return [{ label: "Marketing", href: "/marketing/broadcasts" }, { label: "Settings" }];
  }
  if (clean === "/onboarding") {
    return [{ label: "Onboarding" }];
  }
  if (clean === "/about") {
    return [{ label: "About" }];
  }
  if (clean === "/settings") {
    return [{ label: "Settings" }];
  }
  if (
    clean === "/settings/payment" ||
    clean === "/settings/team" ||
    clean === "/settings/notifications" ||
    clean === "/settings/api-keys" ||
    clean === "/settings/ai-assistants" ||
    clean === "/settings/audit-log" ||
    clean === "/settings/storage"
  ) {
    const tabLabels: Record<string, string> = {
      payment: "Payments",
      team: "Team",
      notifications: "Notifications",
      "api-keys": "API keys",
      "ai-assistants": "AI assistants",
      "audit-log": "Audit log",
      storage: "Storage",
    };
    const tab = clean.split("/")[2];
    return [{ label: "Settings", href: "/settings" }, { label: tabLabels[tab] }];
  }
  if (clean.startsWith("/settings/")) {
    return [{ label: "Settings", href: "/settings" }, { label: "Configuration" }];
  }

  // Schools
  if (clean.startsWith("/schools")) {
    return [{ label: "Schools" }];
  }

  // Account
  if (clean.startsWith("/account/billing")) {
    return [{ label: "Account", href: "/account" }, { label: "Billing and plan" }];
  }
  if (clean.startsWith("/account")) {
    return [{ label: "Account" }];
  }

  // Support
  if (clean.startsWith("/support")) {
    return [{ label: "Support" }];
  }

  // Blogs
  if (clean.startsWith("/blogs")) {
    return [{ label: "Blogs" }];
  }

  // Pages
  if (clean.startsWith("/pages")) {
    return [{ label: "Pages" }];
  }

  return [];
}

// If explicit items exist, use them. If explicit items only have 1 generic entry
// but fallback has deeper navigation hierarchy, prefer fallback.
function shownBreadcrumbs(pathname: string, explicitItems: BreadcrumbItemType[]) {
  const fallback = getFallbackBreadcrumbs(pathname);
  return explicitItems.length > 1
    ? explicitItems
    : fallback.length > explicitItems.length
      ? fallback
      : explicitItems.length === 1
        ? explicitItems
        : fallback;
}

const ADMIN_TITLE = "CourseLit admin";

/**
 * The browser tab's title: the page and what it belongs to, from the same
 * trail as the breadcrumb ("Content · My course | CourseLit admin"), else the
 * area the address names.
 */
export function adminPageTitle(
  pathname: string,
  explicitItems: BreadcrumbItemType[],
): string {
  const labels = shownBreadcrumbs(pathname, explicitItems).map((item) => item.label);
  const area = pathname.split("/").filter(Boolean)[0]?.replaceAll("-", " ");
  const page = labels.length
    ? labels.slice(-2).reverse().join(" · ")
    : area
      ? area.charAt(0).toUpperCase() + area.slice(1)
      : "";
  return page ? `${page} | ${ADMIN_TITLE}` : ADMIN_TITLE;
}

export function AdminPageTitle() {
  return <title>{adminPageTitle(usePathname(), useBreadcrumbItems())}</title>;
}

export function AdminBreadcrumb() {
  const items = shownBreadcrumbs(usePathname(), useBreadcrumbItems());

  if (items.length === 0) return null;

  return (
    <Breadcrumb>
      <BreadcrumbList>
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          return (
            <Fragment key={`${item.label}-${index}`}>
              <BreadcrumbItem className={isLast ? undefined : "hidden md:inline-flex"}>
                {isLast || !item.href ? (
                  <BreadcrumbPage className="max-w-[200px] truncate">
                    {item.label}
                  </BreadcrumbPage>
                ) : (
                  <BreadcrumbLink asChild className="max-w-[200px] truncate">
                    <Link href={item.href}>{item.label}</Link>
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
              {!isLast && <BreadcrumbSeparator className="hidden md:inline-flex" />}
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
