// Which sign-in options a school offers, decided from the public
// login-methods response. Kept free of React so it can be tested.

export type LoginMethod = "email" | "google" | "sso";

export type LoginOptions = {
  loginMethods: LoginMethod[];
  showEmail: boolean;
  showGoogle: boolean;
  showSso: boolean;
  ssoLabel: string;
};

/**
 * What the sign-in forms say, in one language. Client components get it from
 * `useAuthText()`; the English default keeps this module free of React.
 */
export type AuthText = {
  signInWithProvider: (name: string) => string;
  signInWithSso: string;
  googleFailed: string;
  ssoFailed: string;
  ssoRequired: string;
  ssoUnavailable: string;
  emailSignInDisabled: string;
  rateLimited: string;
  /** "Too many attempts. Try again in N seconds." */
  rateLimitedSeconds: (seconds: number) => string;
  /** "Too many attempts. Try again in N minutes." */
  rateLimitedMinutes: (minutes: number) => string;
  captchaFailed: string;
  sendCodeFailed: string;
  invalidCode: string;
  accountDeactivated: string;
  signInMethodDisabled: string;
  saveNameFailed: string;
};

export const SSO_REQUIRED_MESSAGE =
  "Your school requires single sign-on for this email address. Use the button below to continue.";

export const ENGLISH_AUTH_TEXT: AuthText = {
  signInWithProvider: (name) => `Sign in with ${name}`,
  signInWithSso: "Sign in with SSO",
  googleFailed: "Google sign-in didn't finish. Please try again.",
  ssoFailed: "Single sign-on didn't finish. Please try again.",
  ssoRequired: SSO_REQUIRED_MESSAGE,
  ssoUnavailable:
    "Your school requires single sign-on for this email address, but it isn't available right now. Please contact your school.",
  emailSignInDisabled: "Email sign-in isn't available for this school.",
  rateLimited: "Please wait a moment before asking for another code.",
  rateLimitedSeconds: (seconds) =>
    `Too many attempts. Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`,
  rateLimitedMinutes: (minutes) =>
    `Too many attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
  captchaFailed: "We couldn't confirm you're not a robot. Please try again.",
  sendCodeFailed: "Unable to send a sign-in code.",
  invalidCode: "Invalid or expired code. Check it, or ask for a new one.",
  accountDeactivated:
    "Your account at this school is deactivated. Please contact the school.",
  signInMethodDisabled: "This sign-in method isn't available here.",
  saveNameFailed: "Unable to save your name.",
};

export const DEFAULT_LOGIN_OPTIONS: LoginOptions = resolveLoginOptions(null);

const KNOWN: LoginMethod[] = ["email", "google", "sso"];

/** Label of the SSO button: "Sign in with <name>", or "Sign in with SSO". */
export function ssoButtonLabel(
  displayName?: string | null,
  text: AuthText = ENGLISH_AUTH_TEXT,
): string {
  const name = displayName?.trim();
  return name ? text.signInWithProvider(name) : text.signInWithSso;
}

/** Turn the login-methods response into what the sign-in forms show. A
 * missing or malformed response falls back to email only. */
export function resolveLoginOptions(
  data: { loginMethods?: unknown; ssoDisplayName?: unknown } | null | undefined,
  text: AuthText = ENGLISH_AUTH_TEXT,
): LoginOptions {
  const listed = Array.isArray(data?.loginMethods) ? data.loginMethods : null;
  const loginMethods = listed
    ? KNOWN.filter((method) => listed.includes(method))
    : (["email"] as LoginMethod[]);
  return {
    loginMethods,
    showEmail: loginMethods.includes("email"),
    showGoogle: loginMethods.includes("google"),
    showSso: loginMethods.includes("sso"),
    ssoLabel: ssoButtonLabel(
      typeof data?.ssoDisplayName === "string" ? data.ssoDisplayName : null,
      text,
    ),
  };
}

/** The message for the `?error=` value a failed provider sign-in redirects with,
 * and for the `?reason=` beside it when the school refused the learner. */
export function loginErrorFromQuery(
  value: string | null,
  text: AuthText = ENGLISH_AUTH_TEXT,
  reason: string | null = null,
): string | null {
  if (value === "google") {
    if (reason === "account_deactivated") return text.accountDeactivated;
    if (reason === "sso_required") return text.ssoRequired;
    if (reason === "sso_unavailable") return text.ssoUnavailable;
    if (reason === "sign_in_method_disabled") return text.signInMethodDisabled;
    return text.googleFailed;
  }
  if (value === "sso") return text.ssoFailed;
  return null;
}

/** Raised when the email-code endpoint refuses because of the school's sign-in rules. */
export class SignInRefusedError extends Error {
  constructor(
    readonly reason: "sso_required" | "sso_unavailable" | "sign_in_method_disabled",
    message: string,
  ) {
    super(message);
    this.name = "SignInRefusedError";
  }
}

export function isSsoRequired(error: unknown): boolean {
  return error instanceof SignInRefusedError && error.reason === "sso_required";
}
