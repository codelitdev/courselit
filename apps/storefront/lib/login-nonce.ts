/**
 * The cookie that ties a sign-in started on this site (Google, single
 * sign-on) to the browser that started it.
 *
 * Over https it is a `__Host-` cookie, like the learner session, so only this
 * exact host can set it. Browsers refuse that prefix over plain http (local
 * development), where the cookie keeps its plain name.
 */
export const LOGIN_NONCE_COOKIE = "courselit.login.nonce";
export const SECURE_LOGIN_NONCE_COOKIE = `__Host-${LOGIN_NONCE_COOKIE}`;
export const LOGIN_NONCE_MAX_AGE_SECONDS = 10 * 60;

/** Whether the visitor reached this site over https. */
export function isSecureRequest(request: {
  headers: Pick<Headers, "get">;
  nextUrl: { protocol: string };
}): boolean {
  return (
    request.headers.get("x-forwarded-proto") === "https" ||
    request.nextUrl.protocol === "https:"
  );
}

/**
 * The cookies that start a sign-in. Over https the plain one is set too, for
 * a server of the previous version that finishes the sign-in during a deploy;
 * this version doesn't read it.
 */
export function loginNonceCookies(nonce: string, secure: boolean) {
  const names = secure
    ? [SECURE_LOGIN_NONCE_COOKIE, LOGIN_NONCE_COOKIE]
    : [LOGIN_NONCE_COOKIE];
  return names.map((name) => ({
    name,
    value: nonce,
    httpOnly: true,
    secure,
    sameSite: "lax" as const,
    path: "/",
    maxAge: LOGIN_NONCE_MAX_AGE_SECONDS,
  }));
}

/**
 * The nonce of the sign-in being finished. `uptimeSeconds` is how long this
 * server has run: over https the plain cookie counts only while a sign-in that
 * the previous version started can still be open.
 */
export function readLoginNonce(
  cookies: readonly string[],
  secure: boolean,
  uptimeSeconds: number = process.uptime(),
): string | null {
  const read = (name: string) =>
    cookies.find((cookie) => cookie.startsWith(`${name}=`))?.slice(name.length + 1) ||
    null;
  if (!secure) return read(LOGIN_NONCE_COOKIE);
  return (
    read(SECURE_LOGIN_NONCE_COOKIE) ??
    (uptimeSeconds < LOGIN_NONCE_MAX_AGE_SECONDS ? read(LOGIN_NONCE_COOKIE) : null)
  );
}

/** `Set-Cookie` values that forget the nonce once it is used. */
export function clearLoginNonceHeaders(secure: boolean): string[] {
  const clear = "Path=/; HttpOnly; SameSite=Lax; Max-Age=0";
  return [
    `${LOGIN_NONCE_COOKIE}=; ${clear}`,
    ...(secure ? [`${SECURE_LOGIN_NONCE_COOKIE}=; ${clear}; Secure`] : []),
  ];
}
