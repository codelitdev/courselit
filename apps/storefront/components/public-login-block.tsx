"use client";

import { safeRedirectPath } from "@courselit/api-contract/safe-redirect";
import Link from "next/link";
import { type FormEvent, useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { ExternalLoginButton } from "@/components/auth/external-login-button";
import { useAuthText } from "@/components/auth/use-auth-text";
import { useRetryCountdown } from "@/components/auth/use-retry-countdown";
import { CourseLitLoadingIcon } from "@/components/course-lit-loader";
import { LearnerNameStep } from "@/components/learner-name-step";
import { publicApiPath, useLegalPages, useSchoolId } from "@/components/school-context";
import {
  LearnerButton,
  LearnerInput,
  LearnerLabel,
  LearnerText2,
} from "@/components/themed-page-builder";
import { readSignedInHint } from "@/lib/header-account";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import {
  requestEmailCode,
  signInWithGoogle,
  signInWithSso,
  verifyEmailCode,
} from "@/lib/learner-sign-in";
import {
  DEFAULT_LOGIN_OPTIONS,
  isSsoRequired,
  loginErrorFromQuery,
  resolveLoginOptions,
} from "@/lib/login-methods";
import {
  codeAlreadySentTo,
  RateLimitedError,
  rateLimitedMessage,
} from "@/lib/rate-limit";
import { requestErrorFrom } from "@/lib/request-json";
import {
  clearLearnerIdentityLink,
  learnerHeaders,
  writeLearnerIdentityLink,
} from "@/lib/school";
import { useSchoolThemeStyle } from "@/lib/school-theme-context";

type OtpStep = "email" | "otp" | "name";

function destinationAfterLogin() {
  if (typeof window === "undefined") return "/dashboard";
  const next = new URLSearchParams(window.location.search).get("next");
  return safeRedirectPath(next, "/dashboard");
}

/**
 * CourseLit-owned login block rendered inside the runtime site page. The page
 * renderer owns the surrounding header, footer, section, and theme.
 */
export function PublicLoginBlock() {
  const theme = useSchoolThemeStyle();
  const schoolId = useSchoolId();
  const legalPages = useLegalPages();
  const t = useTranslations("auth");
  const tCommon = useTranslations("common");
  const authText = useAuthText();
  const errorText = useLearnerErrorMessage();
  const [otpStep, setOtpStep] = useState<OtpStep>("email");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  /** The address the last sign-in code went to. */
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [identityLinkToken] = useState(() => {
    if (typeof window === "undefined") return "";
    const query = new URLSearchParams(window.location.search);
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    return fragment.get("identityLink") ?? query.get("identityLink") ?? "";
  });
  const [error, setError] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const query = new URLSearchParams(window.location.search);
    return loginErrorFromQuery(query.get("error"), authText, query.get("reason"));
  });
  const [loading, setLoading] = useState(false);
  // After a 429 the code button waits out the limit with a live countdown.
  const cooldown = useRetryCountdown();
  const waiting = cooldown.remaining > 0;
  const [loginMethods, setLoginMethods] = useState(DEFAULT_LOGIN_OPTIONS);
  const [ssoRequired, setSsoRequired] = useState(false);

  // A learner who is already signed in (Back after signing in, a bookmark, a
  // page restored from the back/forward cache) goes straight on. Only browsers
  // that signed in before are checked, so other visitors make no request.
  useEffect(() => {
    if (identityLinkToken) return;
    let active = true;
    function continueIfSignedIn() {
      if (!readSignedInHint()) return;
      void fetch("/api/v1/learner/me", {
        cache: "no-store",
        credentials: "include",
        headers: learnerHeaders(),
      })
        .then((response) => {
          if (active && response.ok) window.location.replace(destinationAfterLogin());
        })
        .catch(() => {});
    }
    continueIfSignedIn();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) continueIfSignedIn();
    };
    window.addEventListener("pageshow", onPageShow);
    return () => {
      active = false;
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [identityLinkToken]);

  useEffect(() => {
    void fetch(publicApiPath(schoolId, "/login-methods"))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setLoginMethods(resolveLoginOptions(data, authText));
      })
      .catch(() => {});
  }, [schoolId, authText]);

  async function requestOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await requestEmailCode(email, authText);
      setCodeSentTo(email);
      setOtpStep("otp");
    } catch (caught) {
      if (caught instanceof RateLimitedError) {
        // The code already sent to this address still works: go back to it.
        if (codeAlreadySentTo(email, codeSentTo)) setOtpStep("otp");
        if (caught.retryAfterSeconds) {
          cooldown.start(caught.retryAfterSeconds);
          return;
        }
      }
      if (isSsoRequired(caught)) setSsoRequired(true);
      setError(errorText(caught, t("sendCodeFailed")));
    } finally {
      setLoading(false);
    }
  }

  async function verifyOtp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const { needsName } = await verifyEmailCode(email, otp, authText);
      const meHeaders = learnerHeaders();
      if (identityLinkToken)
        meHeaders.set("x-learner-identity-link", identityLinkToken);
      const meRes = await fetch("/api/v1/learner/me", {
        headers: meHeaders,
        credentials: "include",
      });
      if (!meRes.ok) {
        const errorBody = (await meRes.json().catch(() => null)) as {
          message?: string;
          debug?: unknown;
        } | null;
        console.error("GET /api/v1/learner/me failed:", errorBody);
        throw requestErrorFrom(meRes.status, errorBody);
      }
      clearLearnerIdentityLink();
      if (needsName) {
        // A first sign-in: ask what to call them before moving on.
        setOtpStep("name");
        return;
      }
      leaveAfterSignIn();
    } catch (caught) {
      setError(errorText(caught, t("verifyCodeFailed")));
    } finally {
      setLoading(false);
    }
  }

  function leaveAfterSignIn() {
    // Replace, not push: Back after signing in should not land on this form.
    window.location.replace(destinationAfterLogin());
  }

  function handleGoogleSignIn() {
    setError(null);
    setLoading(true);
    if (identityLinkToken) writeLearnerIdentityLink(identityLinkToken);
    signInWithGoogle(destinationAfterLogin());
  }

  function handleSsoSignIn() {
    setError(null);
    setLoading(true);
    if (identityLinkToken) writeLearnerIdentityLink(identityLinkToken);
    signInWithSso(destinationAfterLogin());
  }

  // When the email's domain requires SSO, the email form gives way to the SSO button.
  const showEmail = loginMethods.showEmail && !ssoRequired;
  const showGoogle = loginMethods.showGoogle && !ssoRequired;
  const showSso = loginMethods.showSso;
  const hasExternal = showGoogle || showSso;

  const shownError = waiting ? rateLimitedMessage(authText, cooldown.remaining) : error;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 py-12">
      {otpStep === "name" ? null : (
        <LearnerText2>
          {otpStep === "email" ? t("emailPrompt") : t("codePrompt", { email })}
        </LearnerText2>
      )}

      {identityLinkToken ? (
        <LearnerText2>{t("identityLinkNotice")}</LearnerText2>
      ) : null}

      {otpStep === "name" ? (
        <LearnerNameStep onDone={leaveAfterSignIn} />
      ) : showEmail ? (
        otpStep === "email" ? (
          <form method="post" onSubmit={requestOtp} className="flex flex-col gap-3">
            <LearnerLabel theme={theme} htmlFor="login-email" className="sr-only">
              {t("emailLabel")}
            </LearnerLabel>
            <LearnerInput
              theme={theme}
              id="login-email"
              type="email"
              name="email"
              autoComplete="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                cooldown.clear();
              }}
              placeholder={t("emailPlaceholder")}
              required
            />
            <LearnerButton
              type="submit"
              disabled={loading || waiting}
              className="w-full"
              aria-label={loading ? t("sending") : t("getCode")}
            >
              {loading ? <CourseLitLoadingIcon size={14} /> : t("getCode")}
            </LearnerButton>
          </form>
        ) : (
          <form method="post" onSubmit={verifyOtp} className="flex flex-col gap-3">
            <LearnerLabel theme={theme} htmlFor="login-code">
              {t("codeLabel")}
            </LearnerLabel>
            <LearnerInput
              theme={theme}
              id="login-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              value={otp}
              onChange={(event) => setOtp(event.target.value.replace(/\D/g, ""))}
              placeholder={t("codePlaceholder")}
              required
            />
            <LearnerButton
              type="submit"
              disabled={loading || otp.length !== 6}
              aria-label={loading ? t("verifying") : tCommon("continue")}
            >
              {loading ? <CourseLitLoadingIcon size={14} /> : tCommon("continue")}
            </LearnerButton>
            <LearnerButton
              type="button"
              variant="link"
              size="sm"
              onClick={() => {
                setOtpStep("email");
                setOtp("");
                setError(null);
              }}
            >
              {t("useDifferentEmail")}
            </LearnerButton>
          </form>
        )
      ) : null}

      {showEmail && hasExternal && otpStep === "email" ? (
        <div className="relative my-1 flex items-center justify-center">
          <div className="absolute inset-x-0 border-t border-border" />
          <LearnerText2
            component="span"
            className="relative bg-background px-2 text-xs uppercase text-muted-foreground"
          >
            {t("or")}
          </LearnerText2>
        </div>
      ) : null}

      {otpStep === "email" ? (
        <div className="flex flex-col gap-2">
          {showGoogle ? (
            <ExternalLoginButton
              provider="google"
              disabled={loading}
              onClick={handleGoogleSignIn}
            />
          ) : null}
          {showSso ? (
            <ExternalLoginButton
              provider="sso"
              label={loginMethods.ssoLabel}
              disabled={loading}
              onClick={handleSsoSignIn}
            />
          ) : null}
        </div>
      ) : null}

      {shownError ? (
        <LearnerText2 role="alert" className="text-destructive">
          {shownError}
        </LearnerText2>
      ) : null}

      {legalPages.terms ? (
        <LearnerText2 className="text-center text-xs text-muted-foreground">
          {t.rich("termsNotice", {
            link: (chunks) => (
              <Link href="/terms" className="underline">
                {chunks}
              </Link>
            ),
          })}
        </LearnerText2>
      ) : null}
    </div>
  );
}
