"use client";

import { Button } from "@codelitdev/design-system";
import { safeRedirectPath } from "@courselit/api-contract/safe-redirect";
import { CAPTCHA_ERROR_MESSAGE, captchaHeaders } from "@courselit/page-blocks/captcha";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { GoogleSignInButton } from "@/components/google-sign-in-button";
import { CourseLitLogo } from "@/components/layout/courselit-logo";
import { LearnerIntlPreview } from "@/components/learner-intl-preview";
import { LegalNotice } from "@/components/legal-notice";
import { useRetryCountdown } from "@/hooks/use-retry-countdown";
import {
  googleSignInAvailable,
  googleSignInRequest,
  takeGoogleSignInError,
} from "@/lib/google-sign-in";
import { retryAfterSeconds, tooManyAttemptsMessage } from "@/lib/rate-limit";
import { NETWORK_ERROR_MESSAGE } from "@/lib/response-message";
import { normalizeSignInCode } from "@/lib/sign-in-code";

function destinationAfterSignIn() {
  const next = new URLSearchParams(window.location.search).get("next");
  return safeRedirectPath(next, "/");
}

/** English learner messages, for the page-blocks code this page uses. */
export default function SignInPage() {
  return (
    <LearnerIntlPreview locale="en">
      <SignInForm />
    </LearnerIntlPreview>
  );
}

function SignInForm() {
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Confirms that "Send a new code" sent one.
  const [notice, setNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [googleAvailable, setGoogleAvailable] = useState(false);
  const [openingGoogle, setOpeningGoogle] = useState(false);
  const [verifying, setVerifying] = useState(false);
  // Holds the captcha checkbox, right above whichever send button is showing.
  const captchaSlot = useRef<HTMLDivElement>(null);
  // After a 429 the send buttons wait out the limit with a live countdown.
  const cooldown = useRetryCountdown();
  const waiting = cooldown.remaining > 0;

  // Someone already signed in (Back after signing in, a bookmark, a page
  // restored from the back/forward cache) goes straight on.
  useEffect(() => {
    let active = true;
    function continueIfSignedIn() {
      void fetch("/api/auth/get-session", { cache: "no-store", credentials: "include" })
        .then(async (response) => {
          if (!active || !response.ok) return;
          const body = (await response.json().catch(() => null)) as {
            user?: unknown;
          } | null;
          if (active && body?.user) window.location.replace(destinationAfterSignIn());
        })
        .catch(() => {});
    }
    continueIfSignedIn();
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      continueIfSignedIn();
      // Back from Google's page: the button works again.
      setOpeningGoogle(false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => {
      active = false;
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  useEffect(() => {
    // Google sign-in comes back here with an error code when it fails.
    const failed = takeGoogleSignInError(window.location.href);
    if (failed) {
      setError(failed.message);
      window.history.replaceState(window.history.state, "", failed.path);
    }
    let active = true;
    void googleSignInAvailable().then((available) => {
      if (active) setGoogleAvailable(available);
    });
    return () => {
      active = false;
    };
  }, []);

  async function continueWithGoogle() {
    if (openingGoogle || waiting) return;
    setError(null);
    setNotice(null);
    setOpeningGoogle(true);
    try {
      const response = await fetch("/api/auth/sign-in/social", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          googleSignInRequest(window.location.origin, destinationAfterSignIn()),
        ),
      });
      const body = (await response.json().catch(() => null)) as {
        url?: string;
      } | null;
      if (response.ok && body?.url) {
        window.location.assign(body.url);
        return;
      }
      const seconds = retryAfterSeconds(response);
      if (seconds) cooldown.start(seconds);
      else setError("Google sign-in couldn't be started. Please try again.");
    } catch {
      setError(NETWORK_ERROR_MESSAGE);
    }
    setOpeningGoogle(false);
  }

  async function sendCode(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (sending || waiting) return;
    setError(null);
    setNotice(null);
    setSending(true);
    try {
      let captcha: Record<string, string>;
      try {
        captcha = await captchaHeaders("login", captchaSlot.current);
      } catch {
        setError(CAPTCHA_ERROR_MESSAGE);
        return;
      }
      const response = await fetch("/api/auth/email-otp/send-verification-otp", {
        method: "POST",
        headers: { "content-type": "application/json", ...captcha },
        body: JSON.stringify({ email, type: "sign-in" }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          code?: string;
          message?: string;
          details?: { retryAfterSeconds?: unknown };
        } | null;
        if (response.status === 429) {
          const seconds = retryAfterSeconds(response, body);
          if (seconds) cooldown.start(seconds);
          else setError(tooManyAttemptsMessage(null));
          return;
        }
        setError(
          body?.code === "VERIFICATION_FAILED" || body?.code === "MISSING_RESPONSE"
            ? CAPTCHA_ERROR_MESSAGE
            : body?.code === "DISPOSABLE_EMAIL" && body.message
              ? body.message
              : "Unable to send a sign-in code.",
        );
        return;
      }
      if (sent) setNotice(`We sent a new code to ${email}.`);
      setSent(true);
    } catch {
      setError(NETWORK_ERROR_MESSAGE);
    } finally {
      setSending(false);
    }
  }

  async function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (verifying) return;
    setError(null);
    setNotice(null);
    setVerifying(true);
    try {
      const response = await fetch("/api/auth/sign-in/email-otp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, otp, name: email.split("@")[0] }),
      });
      if (response.status === 429) {
        const body = await response.json().catch(() => null);
        setError(tooManyAttemptsMessage(retryAfterSeconds(response, body)));
        return;
      }
      if (!response.ok) {
        setError(
          response.status >= 500
            ? "Unable to sign in right now. Please try again."
            : "That code is invalid or expired.",
        );
        return;
      }
      // Replace, not push: Back after signing in should not land on this form.
      window.location.replace(destinationAfterSignIn());
    } catch {
      setError(NETWORK_ERROR_MESSAGE);
    } finally {
      setVerifying(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="card auth-card stack">
        <div className="flex items-center gap-3">
          <div className="flex aspect-square size-10 shrink-0 items-center justify-center rounded-md bg-[var(--primary-soft)]">
            <CourseLitLogo className="size-8" />
          </div>
          <div>
            <p className="eyebrow">CourseLit</p>
            <h1>Sign in</h1>
          </div>
        </div>
        <p className="subtitle">
          {sent
            ? "Access your school dashboard."
            : "Enter your email to sign in or create an account."}
        </p>
        {!sent ? (
          <form onSubmit={sendCode} className="stack">
            <label>
              Email
              <input
                type="email"
                name="email"
                autoComplete="username"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </label>
            <div className="flex flex-col">
              <div ref={captchaSlot} />
              <Button type="submit" disabled={sending || waiting}>
                Send sign-in code
              </Button>
            </div>
            {googleAvailable ? (
              <GoogleSignInButton
                disabled={openingGoogle || waiting}
                onClick={() => void continueWithGoogle()}
              />
            ) : null}
          </form>
        ) : (
          <form onSubmit={verifyCode} className="stack">
            <p>Enter the code sent to {email}.</p>
            {process.env.NODE_ENV === "development" ? (
              <p className="muted">
                In development the code is printed in the API server log.
              </p>
            ) : null}
            <label>
              Sign-in code
              <input
                inputMode="numeric"
                name="otp"
                autoComplete="one-time-code"
                value={otp}
                onChange={(event) => setOtp(normalizeSignInCode(event.target.value))}
                required
              />
            </label>
            <Button type="submit" disabled={verifying}>
              Sign in
            </Button>
            <div className="flex flex-col">
              <div ref={captchaSlot} />
              <Button
                type="button"
                variant="ghost"
                disabled={sending || waiting}
                onClick={() => void sendCode()}
              >
                Send a new code
              </Button>
            </div>
            <Button
              type="button"
              variant="ghost"
              // Going back would remove a captcha that is still being answered.
              disabled={sending}
              onClick={() => {
                setSent(false);
                setOtp("");
                setError(null);
                setNotice(null);
              }}
            >
              Use a different email
            </Button>
          </form>
        )}
        {sent ? null : <LegalNotice />}
        {waiting ? (
          <p role="alert">{tooManyAttemptsMessage(cooldown.remaining)}</p>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : notice ? (
          <p role="status">{notice}</p>
        ) : null}
      </section>
    </main>
  );
}
