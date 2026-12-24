import { describe, expect, it } from "bun:test";
import {
  clearLoginNonceHeaders,
  loginNonceCookies,
  readLoginNonce,
} from "./login-nonce";

const PLAIN = "courselit.login.nonce";
const HOST = `__Host-${PLAIN}`;

describe("sign-in nonce cookie", () => {
  it("is bound to the host over https and has a plain name over http", () => {
    expect(loginNonceCookies("n", true).map((cookie) => cookie.name)).toEqual([
      HOST,
      PLAIN,
    ]);
    expect(loginNonceCookies("n", true)[0]).toMatchObject({ secure: true, path: "/" });
    expect(loginNonceCookies("n", false)).toMatchObject([
      { name: PLAIN, secure: false },
    ]);
  });

  it("reads the host cookie over https whatever the plain one holds", () => {
    expect(readLoginNonce([`${PLAIN}=other`, `${HOST}=mine`], true, 0)).toBe("mine");
    expect(readLoginNonce([`${PLAIN}=other`], true, 3600)).toBeNull();
    expect(readLoginNonce([`${PLAIN}=local`], false, 3600)).toBe("local");
  });

  it("finishes sign-ins the previous version started just before a deploy", () => {
    expect(readLoginNonce([`${PLAIN}=before`], true, 60)).toBe("before");
    expect(readLoginNonce([`${PLAIN}=before`], true, 600)).toBeNull();
  });

  it("clears both names over https", () => {
    expect(clearLoginNonceHeaders(false)).toHaveLength(1);
    expect(clearLoginNonceHeaders(true)[1]).toBe(
      `${HOST}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`,
    );
  });
});
