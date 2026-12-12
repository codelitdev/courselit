/**
 * Sign-in codes are six digits, but people paste or type them with spaces or
 * dashes ("513 354"). Keep only the digits, as the storefront sign-in does,
 * so the code the server checks is the one in the email (#1176).
 */
export function normalizeSignInCode(input: string): string {
  return input.replace(/\D/g, "");
}
