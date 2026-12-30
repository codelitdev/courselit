import { type NextRequest, NextResponse } from "next/server";
import {
  clearLoginNonceHeaders,
  isSecureRequest,
  LOGIN_NONCE_COOKIE,
  readLoginNonce,
} from "@/lib/login-nonce";
import { readBodyWithin } from "@/lib/request-body";
import { isCrossOriginWrite } from "@/lib/request-origin";
import { resolveSchoolForRequest } from "@/lib/school-resolution";

const CLIENT_IP_HEADER = "x-courselit-client-ip";
const API_URL = (process.env.API_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

async function proxy(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) {
  try {
    const { path } = await context.params;
    if (path[0] !== "v1") {
      return NextResponse.json(
        {
          code: "not_found",
          message: "Storefront app only proxies public and learner APIs.",
        },
        { status: 404 },
      );
    }
    if (isCrossOriginWrite(request.method, request.headers)) {
      return NextResponse.json(
        { code: "forbidden", message: "Cross-origin requests can't change data." },
        { status: 403 },
      );
    }
    const suffix = path.join("/");
    const target = `${API_URL}/${suffix}${request.nextUrl.search}`;
    // Redeeming a Google sign-in ticket needs the school and the nonce cookie
    // this site set when the learner started.
    const isTicketConsume = suffix === "v1/auth/tickets/consume";
    const headers = new Headers(request.headers);
    headers.delete("host");
    // The browser never names the school: learner routes get it from the
    // request host below, public routes carry it in the path. A preview must
    // be of this school's product, so it names the host's school too.
    headers.delete("x-school-id");
    headers.delete("x-tenant-id");
    headers.delete("x-forwarded-host");
    // The API resolves the client address from the forwarded chain, which is
    // passed through unchanged. A browser must never set the internal header.
    headers.delete(CLIENT_IP_HEADER);
    if (path[1] === "learner" || path[1] === "preview" || isTicketConsume) {
      const resolution = await resolveSchoolForRequest(request);
      if (resolution.status === "unavailable") {
        return NextResponse.json(
          { code: "service_unavailable", message: "School lookup is unavailable." },
          { status: 503 },
        );
      }
      if (resolution.status === "unknown") {
        return NextResponse.json(
          { code: "tenant_required", message: "This host is not a school website." },
          { status: 404 },
        );
      }
      if (resolution.status === "offline") {
        return NextResponse.json(
          { code: "forbidden", message: "This site isn't available." },
          { status: 403 },
        );
      }
      headers.set("x-school-id", resolution.schoolId);
    }
    // Only this school's own cookies reach the API: the learner session, and
    // the sign-in nonce when redeeming a ticket.
    const rawCookie = request.headers.get("cookie");
    const sent = (rawCookie ?? "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean);
    const cookies = sent.filter((part) => {
      const name = part.split("=", 1)[0];
      return (
        name === "courselit.learner.session" ||
        name === "__Host-courselit.learner.session"
      );
    });
    // The API knows the nonce by its plain name, whatever this site called it.
    const secure = isSecureRequest(request);
    const nonce = isTicketConsume ? readLoginNonce(sent, secure) : null;
    if (nonce) cookies.push(`${LOGIN_NONCE_COOKIE}=${nonce}`);
    if (cookies.length > 0) {
      headers.set("cookie", cookies.join("; "));
    } else {
      headers.delete("cookie");
    }
    let body: BodyInit | undefined;
    if (request.method !== "GET" && request.method !== "HEAD") {
      const read = await readBodyWithin(request);
      if (!read) {
        return NextResponse.json(
          {
            code: "validation_failed",
            message: "The request body is too large.",
            details: { reason: "body_too_large" },
          },
          { status: 413 },
        );
      }
      body = read;
    }
    const response = await fetch(target, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
      // Closing the tab must close the API's stream too. Writes still run to
      // the end, as they would without the proxy.
      signal: request.method === "GET" ? request.signal : undefined,
    });
    const outputHeaders = new Headers();
    for (const name of [
      "content-type",
      // Names a download (e.g. a product's files as `<title>.zip`).
      "content-disposition",
      "location",
      "x-request-id",
      "retry-after",
    ]) {
      const value = response.headers.get(name);
      if (value) outputHeaders.set(name, value);
    }
    const setCookies = response.headers.getSetCookie?.() ?? [];
    for (const cookie of setCookies) {
      outputHeaders.append("set-cookie", cookie);
    }
    if (isTicketConsume) {
      for (const cookie of clearLoginNonceHeaders(secure)) {
        outputHeaders.append("set-cookie", cookie);
      }
    }
    // An event stream never ends, so reading it whole would answer nothing.
    if (response.headers.get("content-type")?.startsWith("text/event-stream")) {
      // no-transform and x-accel-buffering keep compression and proxies from
      // holding events back.
      outputHeaders.set("cache-control", "no-cache, no-transform");
      outputHeaders.set("x-accel-buffering", "no");
      return new NextResponse(response.body, {
        status: response.status,
        headers: outputHeaders,
      });
    }
    // A Response for 204, 205 or 304 must have a null body; even an empty
    // buffer makes the constructor throw.
    const buffer = NULL_BODY_STATUSES.has(response.status)
      ? null
      : await response.arrayBuffer();
    return new NextResponse(buffer, {
      status: response.status,
      headers: outputHeaders,
    });
  } catch (caught) {
    return NextResponse.json(
      { code: "proxy_error", message: String(caught) },
      { status: 502 },
    );
  }
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
