"use client";

import type { ThemeStyle, WidgetProps } from "@frontlit/page-builder/models";
import {
  Button,
  Header1,
  Input,
  Label,
  Section,
  Subheader1,
  Text2,
} from "@frontlit/page-builder/primitives";
import { type FormEvent, useId, useState } from "react";
import {
  DEFAULT_NEWSLETTER_BUTTON,
  DEFAULT_NEWSLETTER_CONFIRMATION,
  DEFAULT_NEWSLETTER_FAILURE,
  DEFAULT_NEWSLETTER_SUCCESS,
  DEFAULT_NEWSLETTER_TITLE,
} from "./constants";
import { publicApiPath } from "../shared/utils";
import type { NewsletterSignupSettings } from "./settings";
import { CAPTCHA_ERROR_MESSAGE, captchaHeaders } from "../../captcha";
import { useBlocksText } from "../../i18n";
import { refusedAsReadOnly } from "../../read-only-school";

/**
 * The school's own wording, or ours in the learner's language. New blocks
 * store the English defaults in their settings, so a stored value that is
 * still exactly that default counts as ours.
 */
function schoolTextOr(
  value: string | undefined,
  englishDefault: string,
  translated: string,
) {
  return value && value !== englishDefault ? value : translated;
}

function sectionTheme(theme: ThemeStyle, settings: NewsletterSignupSettings) {
  const resolved: ThemeStyle = JSON.parse(JSON.stringify(theme));
  resolved.structure.page.width = settings.maxWidth || theme.structure.page.width;
  resolved.structure.section.padding.y =
    settings.verticalPadding || theme.structure.section.padding.y;
  return resolved;
}

export default function NewsletterSignupWidget({
  settings,
  state: { theme },
  editing,
  pageData,
}: WidgetProps<NewsletterSignupSettings>) {
  const resolvedTheme = sectionTheme(theme.theme, settings);
  const { t } = useBlocksText();
  const inputId = useId();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<"subscribed" | "confirmation_sent" | null>(
    null,
  );
  const alignment = settings.alignment ?? "left";
  const title =
    settings.title === DEFAULT_NEWSLETTER_TITLE
      ? t("newsletterTitle")
      : settings.title ||
        (pageData.siteTitle?.trim()
          ? t("newsletterTitleForSite", { siteTitle: pageData.siteTitle.trim() })
          : t("newsletterTitle"));
  const buttonText = schoolTextOr(
    settings.btnText,
    DEFAULT_NEWSLETTER_BUTTON,
    t("subscribe"),
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editing || submitting) return;

    setSubmitting(true);
    setMessage(null);
    try {
      const endpoint = publicApiPath(pageData, "/newsletter/subscribe");
      if (!endpoint) throw new Error("newsletter_signup_unavailable");
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          ...(await captchaHeaders("newsletter")),
        },
        // What the visitor agreed to, kept with their consent record.
        body: JSON.stringify({
          name,
          email,
          consentWording: [title, settings.subtitle, buttonText]
            .map((part) => part?.trim())
            .filter(Boolean)
            .join(" — "),
        }),
      });
      if (!response.ok) {
        if (await refusedAsReadOnly(response)) {
          setMessage(t("schoolReadOnly"));
          return;
        }
        throw new Error("newsletter_signup_failed");
      }
      const body = (await response.json().catch(() => null)) as {
        status?: string;
      } | null;
      setSubmitted(
        body?.status === "confirmation_sent" ? "confirmation_sent" : "subscribed",
      );
      setName("");
      setEmail("");
    } catch (caught) {
      setMessage(
        caught instanceof Error && caught.message === CAPTCHA_ERROR_MESSAGE
          ? t("captchaFailed")
          : schoolTextOr(
              settings.failureMessage,
              DEFAULT_NEWSLETTER_FAILURE,
              t("newsletterFailed"),
            ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Section theme={resolvedTheme} id={settings.cssId} background={settings.background}>
      <form
        method="post"
        onSubmit={(event) => void submit(event)}
        className={`flex w-full flex-col gap-4 ${
          alignment === "center"
            ? "items-center text-center"
            : alignment === "right"
              ? "items-end text-right"
              : "items-start text-left"
        }`}
      >
        <div className="flex flex-col gap-2">
          <Header1 theme={resolvedTheme} as="h2">{title}</Header1>
          {settings.subtitle ? (
            <Subheader1 theme={resolvedTheme} component="span">
              {settings.subtitle}
            </Subheader1>
          ) : null}
        </div>
        {submitted ? (
          <Text2 theme={resolvedTheme} role="status" aria-live="polite">
            {submitted === "confirmation_sent"
              ? schoolTextOr(
                  settings.confirmationMessage,
                  DEFAULT_NEWSLETTER_CONFIRMATION,
                  t("confirmationSent"),
                )
              : schoolTextOr(
                  settings.successMessage,
                  DEFAULT_NEWSLETTER_SUCCESS,
                  t("thanksForSubscribing"),
                )}
          </Text2>
        ) : (
          <div className="newsletter-signup-fields grid w-full max-w-2xl items-end gap-3">
            <div className="flex flex-col items-start gap-1">
              <Label theme={resolvedTheme} htmlFor={`${inputId}-name`}>
                {t("name")}
              </Label>
              <Input
                theme={resolvedTheme}
                id={`${inputId}-name`}
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
                placeholder={t("enterYourName")}
                required
              />
            </div>
            <div className="flex flex-col items-start gap-1">
              <Label theme={resolvedTheme} htmlFor={`${inputId}-email`}>
                {t("email")}
              </Label>
              <Input
                theme={resolvedTheme}
                id={`${inputId}-email`}
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.currentTarget.value)}
                placeholder={t("enterYourEmail")}
                required
              />
            </div>
            <Button
              theme={resolvedTheme}
              type="submit"
              disabled={!editing && (submitting || !name.trim() || !email.trim())}
              className="justify-self-start"
            >
              {submitting ? t("subscribing") : buttonText}
            </Button>
          </div>
        )}
        {message ? (
          <Text2 theme={resolvedTheme} role="alert">
            {message}
          </Text2>
        ) : null}
      </form>
    </Section>
  );
}
