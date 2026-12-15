import { isDisposableEmail } from "@codelitdev/platform/email-domains";
import { APIError } from "better-auth/api";

/** Better Auth endpoints that send a staff sign-in code or sign in with one.
 * A code to a new address is the start of a new staff account. */
export const STAFF_SIGN_UP_ENDPOINTS = [
  "/email-otp/send-verification-otp",
  "/sign-in/email-otp",
] as const;

export const DISPOSABLE_EMAIL_MESSAGE =
  "Disposable or temporary email addresses can't be used to sign up. Use your work or personal email.";

/** On unless `SIGNUP_BLOCK_DISPOSABLE=false`. */
export function blockDisposableSignUps(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.SIGNUP_BLOCK_DISPOSABLE?.trim().toLowerCase() !== "false";
}

/**
 * Refuses a new staff account on a disposable email domain (the shared list in
 * `@codelitdev/platform/email-domains`). Learners sign in through their
 * school's own routes and are not affected.
 */
export function assertStaffSignUpAllowed(
  email: string,
  env: Record<string, string | undefined> = process.env,
): void {
  if (blockDisposableSignUps(env) && isDisposableEmail(email)) {
    throw new APIError("FORBIDDEN", {
      code: "DISPOSABLE_EMAIL",
      message: DISPOSABLE_EMAIL_MESSAGE,
    });
  }
}
