import { googleSignInErrorMessage } from "@courselit/api-contract/google-sign-in";

/** Whether this installation has Google sign-in set up. */
export async function googleSignInAvailable(): Promise<boolean> {
  try {
    const response = await fetch("/api/v1/public/dashboard-sign-in-methods", {
      credentials: "omit",
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { methods?: string[] };
    return body.methods?.includes("google") ?? false;
  } catch {
    return false;
  }
}

/**
 * What to post to `/api/auth/sign-in/social`. `destination` must already be a
 * safe path on this site; a failed sign-in comes back here and keeps it.
 */
export function googleSignInRequest(origin: string, destination: string) {
  const failure = new URL("/login", origin);
  if (destination !== "/") failure.searchParams.set("next", destination);
  return {
    provider: "google",
    callbackURL: `${origin}${destination}`,
    errorCallbackURL: failure.toString(),
  };
}

/**
 * The message for a sign-in page address Google sign-in came back to with an
 * error, and the same address without it, so a reload doesn't show it again.
 */
export function takeGoogleSignInError(
  href: string,
): { message: string; path: string } | null {
  const url = new URL(href);
  const code = url.searchParams.get("error");
  if (code === null) return null;
  url.searchParams.delete("error");
  url.searchParams.delete("error_description");
  return {
    message: googleSignInErrorMessage(code),
    path: `${url.pathname}${url.search}`,
  };
}
