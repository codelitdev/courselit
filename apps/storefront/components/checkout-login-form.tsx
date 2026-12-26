"use client";

import { type FormEvent, useState } from "react";
import { useTranslations } from "use-intl";
import { ExternalLoginButton } from "@/components/auth/external-login-button";
import { useAuthText } from "@/components/auth/use-auth-text";
import { useRetryCountdown } from "@/components/auth/use-retry-countdown";
import { CourseLitLoadingIcon } from "@/components/course-lit-loader";
import { LearnerNameStep } from "@/components/learner-name-step";
import {
  LearnerButton,
  LearnerInput,
  LearnerLabel,
  LearnerText2,
} from "@/components/themed-page-builder";
import { useLearnerErrorMessage } from "@/lib/learner-errors";
import {
  requestEmailCode,
  signInWithGoogle as startGoogleSignIn,
  signInWithSso as startSsoSignIn,
  verifyEmailCode,
} from "@/lib/learner-sign-in";
import { isSsoRequired, resolveLoginOptions } from "@/lib/login-methods";
import {
  codeAlreadySentTo,
  RateLimitedError,
  rateLimitedMessage,
} from "@/lib/rate-limit";
import { learnerHeaders } from "@/lib/school";

type Learner = {
  id: string;
  email: string;
  name: string;
  schoolId?: string;
};

export function CheckoutLoginForm({
  checkoutPath,
  loginMethods,
  ssoDisplayName,
  onComplete,
}: {
  checkoutPath: string;
  loginMethods: string[];
  ssoDisplayName?: string | null;
  googleProviderId?: string | null;
  onComplete: (learner: Learner) => void;
}) {
  const t = useTranslations("auth");
  const authText = useAuthText();
  const errorText = useLearnerErrorMessage();
  const [otpStep, setOtpStep] = useState<"email" | "otp" | "name">("email");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  /** The address the last sign-in code went to. */
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // After a 429 the code button waits out the limit with a live countdown.
  const cooldown = useRetryCountdown();
  const waiting = cooldown.remaining > 0;

  const [ssoRequired, setSsoRequired] = useState(false);
  const options = resolveLoginOptions({ loginMethods, ssoDisplayName }, authText);
  // When the email's domain requires SSO, the email form gives way to the SSO button.
  const showEmail = options.showEmail && !ssoRequired;
  const showGoogle = options.showGoogle && !ssoRequired;
  const showSso = options.showSso;
  const hasExternal = showGoogle || showSso;

  async function completeFromSession() {
    const response = await fetch("/api/v1/learner/me", {
      headers: learnerHeaders(),
      credentials: "include",
      cache: "no-store",
    });
    if (!response.ok) throw new Error(t("sessionFailed"));
    onComplete((await response.json()) as Learner);
  }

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
      if (needsName) {
        // A first sign-in: ask what to call them before going on to pay.
        setOtpStep("name");
        return;
      }
      await completeFromSession();
    } catch (caught) {
      setError(errorText(caught, t("verifyCodeFailed")));
    } finally {
      setLoading(false);
    }
  }

  function signInWithGoogle() {
    setError(null);
    setLoading(true);
    startGoogleSignIn(checkoutPath);
  }

  function signInWithSso() {
    setError(null);
    setLoading(true);
    startSsoSignIn(checkoutPath);
  }

  const shownError = waiting ? rateLimitedMessage(authText, cooldown.remaining) : error;

  return (
    <div className="flex flex-col gap-4">
      {otpStep === "name" ? (
        <LearnerNameStep
          onDone={() =>
            void completeFromSession().catch((caught) =>
              setError(errorText(caught, t("sessionFailed"))),
            )
          }
        />
      ) : showEmail ? (
        otpStep === "email" ? (
          <form method="post" onSubmit={requestOtp} className="flex flex-col gap-3">
            <LearnerInput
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
              aria-label={loading ? t("sending") : t("continueWithEmail")}
            >
              {loading ? <CourseLitLoadingIcon size={14} /> : t("continueWithEmail")}
            </LearnerButton>
          </form>
        ) : (
          <form method="post" onSubmit={verifyOtp} className="flex flex-col gap-3">
            <LearnerText2 className="text-muted-foreground">
              {t("codePrompt", { email })}
            </LearnerText2>
            <LearnerLabel htmlFor="checkout-code">{t("codeLabel")}</LearnerLabel>
            <LearnerInput
              id="checkout-code"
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
              aria-label={loading ? t("verifying") : t("signInAndContinue")}
            >
              {loading ? <CourseLitLoadingIcon size={14} /> : t("signInAndContinue")}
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
              onClick={signInWithGoogle}
            />
          ) : null}
          {showSso ? (
            <ExternalLoginButton
              provider="sso"
              label={options.ssoLabel}
              disabled={loading}
              onClick={signInWithSso}
            />
          ) : null}
        </div>
      ) : null}

      {shownError ? (
        <LearnerText2 className="text-destructive" role="alert">
          {shownError}
        </LearnerText2>
      ) : null}
    </div>
  );
}
