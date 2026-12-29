import { type NextRequest, NextResponse } from "next/server";
import {
  isNegotiablePath,
  markdownSourcePath,
  prefersMarkdown,
} from "@frontlit/site-seo";
import {
  COUPON_COOKIE,
  COUPON_COOKIE_MAX_AGE_SECONDS,
  couponFromParam,
} from "./lib/checkout-coupon";
import { DEV_SCHOOL_COOKIE, resolveSchoolForRequest } from "./lib/school-resolution";

/** Route segment, under `/schools/[schoolId]`, of the Markdown handler
 * (lib/agent-markdown.ts). */
const MARKDOWN_ROUTE = "agent-markdown";

/** A learner notification email's unsubscribe link (apps/api
 * notification-unsubscribe.ts): `/unsubscribe/<token>`. */
const UNSUBSCRIBE_PATH = /^\/unsubscribe\/([^/]+)$/;

/** A product's or community's sales page: `/p/<slug>`. */
const SALES_PAGE = /^\/p\/[^/]+$/;

/** Learner-only and transactional pages: no Markdown version. */
const NON_NEGOTIABLE_PATHS = [
  "/unsubscribe",
  "/dashboard",
  "/checkout",
  "/auth",
  "/login",
  "/join",
  "/course",
  "/certificates",
  "/pwa-offline",
  "/pwa-icon",
  "/manifest.webmanifest",
  `/${MARKDOWN_ROUTE}`,
];

/** Pages where a learner acts on their own account: only this site may show
 * them in a frame. Public pages can be embedded in a school's other sites. */
const OWN_FRAMES_ONLY = /^\/(?:dashboard|checkout|login|auth|join|unsubscribe)(?:\/|$)/;

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Direct access to the internal /schools/* rewrite segment is never allowed.
  if (pathname === "/schools" || pathname.startsWith("/schools/")) {
    return new NextResponse("Not Found", { status: 404 });
  }

  const resolution = await resolveSchoolForRequest(request, { allowQuery: true });

  if (resolution.status === "unavailable") {
    // An API outage is not evidence of an unknown school; do not 404.
    return new NextResponse("Site temporarily unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  if (resolution.status === "offline") {
    // The school exists but isn't live: no plan yet, or suspended. Say nothing
    // more about why.
    return new NextResponse(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>This site isn\'t available</title></head><body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;color:#374151"><p>This site isn\'t available.</p></body></html>',
      {
        status: 503,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        },
      },
    );
  }

  // Unknown hosts do not map to any school; refuse rather than falling through.
  if (resolution.status === "unknown") {
    return new NextResponse("School Not Found", { status: 404 });
  }

  const { schoolId } = resolution;

  // The school sends its default subdomain to its custom domain. Only page
  // loads move: a POST (one-click unsubscribe, for one) still works here.
  if (
    resolution.canonicalOrigin &&
    resolution.redirect &&
    (request.method === "GET" || request.method === "HEAD")
  ) {
    return redirectToOrigin(request, resolution.canonicalOrigin);
  }

  // A mailbox provider's one-click unsubscribe (RFC 8058) POSTs to the same
  // link the learner opens: hand it to the API's unsubscribe operation, which
  // the site's API route forwards. A browser opening the link gets the page.
  const unsubscribe =
    request.method === "POST" ? UNSUBSCRIBE_PATH.exec(pathname) : null;
  if (unsubscribe) {
    const target = request.nextUrl.clone();
    target.pathname = `/api/v1/public/${encodeURIComponent(schoolId)}/notification-emails/unsubscribe/${unsubscribe[1]}`;
    target.search = "";
    return NextResponse.rewrite(target);
  }

  // A shared discount link (`?coupon=CODE` on any page) is remembered for
  // checkout, which applies it. `/checkout?coupon=CODE` without a checkout
  // in progress has nothing to show, so it opens the home page.
  const coupon = couponFromParam(request.nextUrl.searchParams.get("coupon"));
  if (
    coupon &&
    pathname === "/checkout" &&
    !request.nextUrl.searchParams.has("session")
  ) {
    const home = request.nextUrl.clone();
    home.pathname = "/";
    home.search = "";
    const redirect = NextResponse.redirect(home);
    rememberCoupon(redirect, coupon);
    return redirect;
  }

  const rewriteUrl = request.nextUrl.clone();
  rewriteUrl.pathname = `/schools/${schoolId}${pathname}`;
  // Only the uncached twin of a sales page can read the query.
  if (request.nextUrl.search && SALES_PAGE.test(pathname)) {
    rewriteUrl.pathname += "/with-query";
  }

  // Markdown for AI agents: `<path>.md`, or `Accept: text/markdown` on a
  // page URL (which then varies on Accept).
  const mdPath = markdownSourcePath(pathname);
  const markdownByAccept =
    isNegotiablePath(pathname, NON_NEGOTIABLE_PATHS) &&
    prefersMarkdown(request.headers.get("accept"));
  if (mdPath !== null || markdownByAccept) {
    const source = mdPath ?? pathname;
    rewriteUrl.pathname = `/schools/${schoolId}/${MARKDOWN_ROUTE}${source === "/" ? "" : source}`;
  }

  const headers = new Headers(request.headers);
  headers.delete("x-tenant-id");
  headers.set("x-school-id", schoolId);

  const response = NextResponse.rewrite(rewriteUrl, { request: { headers } });
  response.headers.set("x-school-id", schoolId);
  // A subdomain that still serves next to a custom domain must not compete
  // with it in search results. A header covers feeds and Markdown too.
  if (resolution.canonicalOrigin) response.headers.set("X-Robots-Tag", "noindex");
  if (markdownByAccept) response.headers.set("Vary", "Accept");
  if (OWN_FRAMES_ONLY.test(pathname)) {
    response.headers.set("Content-Security-Policy", "frame-ancestors 'self'");
    response.headers.set("X-Frame-Options", "SAMEORIGIN");
  }
  if (coupon) rememberCoupon(response, coupon);
  if (resolution.persistDevSchool) {
    // Local development only: remember `?school=` for later navigations on
    // the bare loopback host (the cookie is host-only).
    response.cookies.set(DEV_SCHOOL_COOKIE, resolution.persistDevSchool, {
      path: "/",
      sameSite: "lax",
      httpOnly: true,
    });
  }
  return response;
}

/** The same page on another origin. Browsers remember it for an hour, which
 * saves returning visitors a round trip. Without a limit they would keep it
 * after the school turned the redirect off. */
function redirectToOrigin(request: NextRequest, origin: string): NextResponse {
  // Set part by part: a path like `//example.com` must not become the host.
  const target = new URL(origin);
  target.pathname = request.nextUrl.pathname;
  target.search = request.nextUrl.search;
  return NextResponse.redirect(target, {
    status: 301,
    headers: { "Cache-Control": "public, max-age=3600" },
  });
}

/** Readable by checkout's script, which applies the code. */
function rememberCoupon(response: NextResponse, coupon: string) {
  response.cookies.set(COUPON_COOKIE, coupon, {
    path: "/",
    sameSite: "lax",
    maxAge: COUPON_COOKIE_MAX_AGE_SECONDS,
  });
}

export default proxy;

export const config = {
  matcher: [
    /*
     * Match all request paths except for:
     * - api routes (/api/*)
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - Static assets: icon.svg, courselit_backdrop_square.webp, sw.js (the
     *   service worker, the same for every school)
     */
    "/((?!api|_next/static|_next/image|icon\\.svg|courselit_backdrop_square\\.webp|sw\\.js).*)",
  ],
};
