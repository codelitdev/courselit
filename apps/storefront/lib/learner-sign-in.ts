import { CAPTCHA_ERROR_MESSAGE, captchaHeaders } from "@courselit/page-blocks/captcha";
import {
  type AuthText,
  ENGLISH_AUTH_TEXT,
  SignInRefusedError,
} from "@/lib/login-methods";
import { writeSignedInHint } from "@/lib/header-account";
import { unsubscribeThisDevice } from "@/lib/pwa-client";
import { RateLimitedError, rateLimitedMessage, retryAfterSeconds } from "@/lib/rate-limit";
import { learnerHeaders } from "@/lib/school";

// Learners sign in to this school only. Email codes and Google both end in a
// school session cookie on this host; nothing here talks to Better Auth.
// `text` (from `useAuthText()`) gives the messages in the school's language.

async function errorMessage(
  response: Response,
  fallback: string,
  text: AuthText,
): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    code?: string;
    message?: string;
    details?: { reason?: string; retryAfterSeconds?: unknown };
  } | null;
  const reason = body?.details?.reason;
  if (reason === "captcha_required" || reason === "captcha_failed") {
    return text.captchaFailed;
  }
  if (reason === "account_deactivated") return text.accountDeactivated;
  if (reason === "sso_required") {
    throw new SignInRefusedError(reason, text.ssoRequired);
  }
  if (reason === "sso_unavailable") {
    throw new SignInRefusedError(reason, text.ssoUnavailable);
  }
  if (reason === "sign_in_method_disabled") {
    throw new SignInRefusedError(reason, text.emailSignInDisabled);
  }
  if (body?.code === "rate_limited" || response.status === 429) {
    const seconds = retryAfterSeconds(response, body);
    throw new RateLimitedError(rateLimitedMessage(text, seconds), seconds);
  }
  return fallback;
}

/** Email a six-digit sign-in code for this school. */
export async function requestEmailCode(
  email: string,
  text: AuthText = ENGLISH_AUTH_TEXT,
): Promise<void> {
  const captcha = await captchaHeaders("login").catch((caught: unknown) => {
    // The captcha package fails in English; say it in the school's language.
    if (caught instanceof Error && caught.message === CAPTCHA_ERROR_MESSAGE) {
      throw new Error(text.captchaFailed);
    }
    throw caught;
  });
  const response = await fetch("/api/v1/learner/auth/email-code", {
    method: "POST",
    headers: learnerHeaders({ "content-type": "application/json", ...captcha }),
    credentials: "include",
    body: JSON.stringify({ email }),
  });
  if (!response.ok) {
    throw new Error(await errorMessage(response, text.sendCodeFailed, text));
  }
}

/** Sign in to this school with the emailed code. `needsName` is true while
 * the learner's name is still the placeholder made from their email. */
export async function verifyEmailCode(
  email: string,
  code: string,
  text: AuthText = ENGLISH_AUTH_TEXT,
): Promise<{ needsName: boolean }> {
  const response = await fetch("/api/v1/learner/auth/email-code/verify", {
    method: "POST",
    headers: learnerHeaders({ "content-type": "application/json" }),
    credentials: "include",
    body: JSON.stringify({ email, code }),
  });
  if (!response.ok) {
    throw new Error(await errorMessage(response, text.invalidCode, text));
  }
  writeSignedInHint(true);
  const body = (await response.json().catch(() => null)) as {
    needsName?: boolean;
  } | null;
  return { needsName: body?.needsName === true };
}

/** Save the name the learner wants to be called by. */
export async function saveLearnerName(
  name: string,
  text: AuthText = ENGLISH_AUTH_TEXT,
): Promise<void> {
  const response = await fetch("/api/v1/learner/me", {
    method: "PATCH",
    headers: learnerHeaders({ "content-type": "application/json" }),
    credentials: "include",
    body: JSON.stringify({ name }),
  });
  if (!response.ok) {
    throw new Error(await errorMessage(response, text.saveNameFailed, text));
  }
}

/** Leave for Google sign-in; the learner comes back to `next` on this site. */
export function signInWithGoogle(next: string) {
  window.location.assign(`/auth/google?next=${encodeURIComponent(next)}`);
}

/** Leave for single sign-on; the learner comes back to `next` on this site. */
export function signInWithSso(next: string) {
  window.location.assign(`/auth/sso?next=${encodeURIComponent(next)}`);
}

/** End the school session on this site. */
export async function signOutLearner() {
  writeSignedInHint(false);
  // While still signed in: this browser stops getting the learner's pushes.
  await unsubscribeThisDevice().catch(() => undefined);
  await fetch("/api/v1/learner/auth/sign-out", {
    method: "POST",
    credentials: "include",
  }).catch(() => undefined);
}
