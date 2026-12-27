export const DISPOSABLE_EMAIL_MESSAGE =
  "Disposable or temporary email addresses can't be used to sign up. Use your work or personal email.";

/**
 * What to tell a school owner or team member whose Google sign-in failed, from
 * the `error` code on the address they were sent back to. Only the code is
 * used: anyone can write a link with an `error_description` of their own.
 */
export function googleSignInErrorMessage(code: string): string {
  switch (code) {
    case "access_denied":
      return "Google sign-in was cancelled.";
    case "account_not_linked":
      return "We couldn't link this Google account to your CourseLit account. Sign in with an email code once, then try Google again.";
    case "DISPOSABLE_EMAIL":
      return DISPOSABLE_EMAIL_MESSAGE;
    default:
      return "Google sign-in didn't finish. Please try again.";
  }
}
