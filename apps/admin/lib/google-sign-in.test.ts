import { afterEach, describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import SignInPage from "@/app/login/page";
import {
  googleSignInAvailable,
  googleSignInRequest,
  takeGoogleSignInError,
} from "./google-sign-in";

const ORIGIN = "https://dash.example.com";
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("Google sign-in on the dashboard", () => {
  it("is offered only when the API lists it", async () => {
    const answer = (response: () => Response) => {
      globalThis.fetch = (async () => response()) as unknown as typeof fetch;
      return googleSignInAvailable();
    };
    expect(await answer(() => Response.json({ methods: ["email", "google"] }))).toBe(
      true,
    );
    expect(await answer(() => Response.json({ methods: ["email"] }))).toBe(false);
    expect(await answer(() => new Response("", { status: 502 }))).toBe(false);
    expect(
      await answer(() => {
        throw new Error("offline");
      }),
    ).toBe(false);
  });

  it("has no button until the API says so", () => {
    const page = renderToStaticMarkup(createElement(SignInPage));
    expect(page).toContain("Send sign-in code");
    expect(page).not.toContain("Google");
  });

  it("keeps the destination on success and on failure", () => {
    expect(googleSignInRequest(ORIGIN, "/team-invitations/t1?a=1&b=2")).toEqual({
      provider: "google",
      callbackURL: `${ORIGIN}/team-invitations/t1?a=1&b=2`,
      errorCallbackURL: `${ORIGIN}/login?next=%2Fteam-invitations%2Ft1%3Fa%3D1%26b%3D2`,
    });
    expect(googleSignInRequest(ORIGIN, "/").errorCallbackURL).toBe(`${ORIGIN}/login`);
  });

  it("explains an error once and never shows text from the address", () => {
    expect(takeGoogleSignInError(`${ORIGIN}/login?next=%2Fa`)).toBeNull();
    expect(
      takeGoogleSignInError(`${ORIGIN}/login?next=%2Fa&error=access_denied`),
    ).toEqual({ message: "Google sign-in was cancelled.", path: "/login?next=%2Fa" });
    expect(
      takeGoogleSignInError(`${ORIGIN}/login?error=boom&error_description=Call+us`),
    ).toEqual({
      message: "Google sign-in didn't finish. Please try again.",
      path: "/login",
    });
  });
});
