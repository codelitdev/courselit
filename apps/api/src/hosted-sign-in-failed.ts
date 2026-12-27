import { googleSignInErrorMessage } from "@courselit/api-contract/google-sign-in";
import type { Express } from "express";
import { escapeHtml } from "./system-mail.js";

const FAILED_PATH = "/oauth/login/failed";

/**
 * Where a Google sign-in started on the hosted sign-in page goes when it fails.
 * It carries the connecting app's signed request, so "Try again" resumes it.
 */
export function hostedSignInFailedUrl(
  publicApiUrl: string,
  oauthQuery: string,
): string {
  const url = new URL(FAILED_PATH, publicApiUrl);
  url.searchParams.set("request", oauthQuery);
  return url.toString();
}

export function registerHostedSignInFailedRoute(app: Express) {
  app.get(FAILED_PATH, (req, res) => {
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    const message = googleSignInErrorMessage(text(req.query.error));
    const retry = `/oauth/login?${text(req.query.request)}`;
    res.type("html").send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Sign-in didn't finish</title>
  </head>
  <body style="margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f4f4f5; color: #171717; font-family: system-ui, sans-serif;">
    <main style="box-sizing: border-box; width: 100%; max-width: 400px; padding: 32px; border: 1px solid #e4e4e7; border-radius: 14px; background: #fff; text-align: center;">
      <h1 style="margin: 0 0 16px; font-size: 22px;">Sign-in didn't finish</h1>
      <p style="margin: 0 0 24px; line-height: 1.5;">${escapeHtml(message)}</p>
      <a href="${escapeHtml(retry)}" style="color: inherit; font-weight: 600;">Back to sign in</a>
    </main>
  </body>
</html>`);
  });
}
