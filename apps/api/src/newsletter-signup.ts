import {
  type Clock,
  createPlatformError,
  type PlatformError,
} from "@codelitdev/platform";
import type { NewsletterSignupSettings } from "@courselit/api-contract";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { MarketingConsent } from "./marketing-consent.js";
import { schoolSiteUrl } from "./membership-events.js";
import {
  emailShowsCourseLitBadge,
  renderSchoolEmail,
  withCourseLitBadge,
} from "./school-emails.js";
import {
  confirmSendLitSignup,
  createSendLitSignupForm,
  SendLitApiError,
  type SendLitConfig,
  type SendLitSignupConfirmationOptions,
  sendLitConfig,
  submitSendLitSignupForm,
  updateSendLitSignupForm,
} from "./sendlit-client.js";
import { getSendLitAuthForSchool } from "./sendlit-service.js";
import type { AppDb } from "./types.js";
import { decryptIntegrationSecret } from "./utils/integration-secrets.js";

type Result<T> = { ok: true; value: T } | { ok: false; error: PlatformError };

/** Newsletter double opt-in is built on a SendLit signup form per school:
 * SendLit emails the confirmation link and subscribes the contact once it's
 * clicked. */
const FORM_NAME = "Website newsletter";

const CANT_SEND =
  "Double opt-in sends a confirmation email to every new subscriber, and your school can't send email yet. Finish setting up mail delivery in Marketing → Settings, then try again.";

const SIGNUPS_UNAVAILABLE =
  "Newsletter signups are unavailable right now. Please try again later.";

const INVALID_LINK =
  "This confirmation link is invalid or has expired. Sign up again to get a new one.";

/** Where the emailed link lands: the school's own site, which confirms the
 * token when the visitor presses the button there. */
export const NEWSLETTER_CONFIRM_PATH = "/newsletter/confirm/";

// SendLit's placeholders: the token in the link, the link in the email.
const TOKEN = "{{token}}";
const CONFIRM_URL = "{{confirmUrl}}";

/** The confirmation email in the school's own voice, linking to its site. */
async function confirmationOptions(
  db: AppDb,
  schoolId: string,
): Promise<SendLitSignupConfirmationOptions | undefined> {
  const [school] = await db
    .select({
      name: schema.schools.name,
      subdomain: schema.schools.subdomain,
      hideCourseLitBranding: schema.schools.hideCourseLitBranding,
      lastPlan: schema.schools.lastPlan,
      locale: schema.schools.locale,
    })
    .from(schema.schools)
    .where(eq(schema.schools.id, schoolId))
    .limit(1);
  const origin = await schoolSiteUrl(db, schoolId);
  if (!school || !origin) return undefined;
  const { locale, t } = createLearnerTranslator(school.locale);
  const rendered = renderSchoolEmail({
    schoolName: school.name,
    lang: locale,
    paragraphs: [t("emails.newsletterConfirmation.body", { school: school.name })],
    button: { label: t("emails.newsletterConfirmation.button"), url: CONFIRM_URL },
    footer: { text: t("emails.newsletterConfirmation.footer") },
  });
  const body = emailShowsCourseLitBadge(school)
    ? withCourseLitBadge(rendered, school.subdomain, locale)
    : rendered;
  return {
    url: `${origin}${NEWSLETTER_CONFIRM_PATH}${TOKEN}`,
    email: {
      subject: t("emails.newsletterConfirmation.subject", { school: school.name }),
      ...body,
    },
  };
}

async function sendlitRow(db: AppDb, schoolId: string) {
  const [row] = await db
    .select()
    .from(schema.schoolIntegrations)
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, schoolId),
        eq(schema.schoolIntegrations.provider, "sendlit"),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function getNewsletterSignupSettings(
  db: AppDb,
  schoolId: string,
): Promise<NewsletterSignupSettings> {
  const row = await sendlitRow(db, schoolId);
  return { doubleOptIn: Boolean(row?.newsletterDoubleOptIn && row.newsletterFormId) };
}

/** SendLit refuses double opt-in while the school's team can't send. */
function senderUnavailable(error: unknown): boolean {
  return (
    error instanceof SendLitApiError &&
    error.status === 422 &&
    (error.code === "confirmation_sender_unavailable" ||
      error.detail === "confirmation_sender_unavailable")
  );
}

export async function updateNewsletterSignupSettings(
  db: AppDb,
  schoolId: string,
  clock: Clock,
  input: NewsletterSignupSettings,
  config: SendLitConfig = sendLitConfig(),
): Promise<Result<NewsletterSignupSettings>> {
  let formId = (await sendlitRow(db, schoolId))?.newsletterFormId ?? null;

  if (input.doubleOptIn) {
    const auth = await getSendLitAuthForSchool(db, schoolId, clock, config);
    if (!auth.ok) return auth;
    const options = {
      config: { ...config, server: auth.value.server || config.server },
    };
    try {
      if (formId) {
        try {
          // Switching it on again re-checks that the school can send.
          await updateSendLitSignupForm(
            auth.value.teamApiKey,
            formId,
            { doubleOptIn: true },
            options,
          );
        } catch (error) {
          if (!(error instanceof SendLitApiError && error.status === 404)) throw error;
          formId = null;
        }
      }
      if (!formId) {
        const form = await createSendLitSignupForm(
          auth.value.teamApiKey,
          { name: FORM_NAME, doubleOptIn: true },
          options,
        );
        formId = form.formId;
      }
    } catch (error) {
      if (senderUnavailable(error)) {
        return {
          ok: false,
          error: createPlatformError("conflict", {
            safeDetails: { reason: CANT_SEND },
            cause: error,
          }),
        };
      }
      return {
        ok: false,
        error: createPlatformError("internal_error", {
          safeDetails: {
            reason: "The mailing service is unavailable. Try again shortly.",
          },
          cause: error,
        }),
      };
    }
  }

  // getSendLitAuthForSchool provisions the row when it is missing.
  await db
    .update(schema.schoolIntegrations)
    .set({
      newsletterFormId: formId,
      newsletterDoubleOptIn: input.doubleOptIn,
      updatedAt: clock.now(),
    })
    .where(
      and(
        eq(schema.schoolIntegrations.schoolId, schoolId),
        eq(schema.schoolIntegrations.provider, "sendlit"),
      ),
    );
  return { ok: true, value: await getNewsletterSignupSettings(db, schoolId) };
}

/** The SendLit form and team key to send a double opt-in signup through,
 * or null when the school subscribes people straight away. */
type ConfirmationForm = {
  formId: string;
  teamApiKey: string;
  server: string;
  confirmation?: SendLitSignupConfirmationOptions;
};

export async function newsletterConfirmationForm(
  db: AppDb,
  schoolId: string,
): Promise<ConfirmationForm | null> {
  const row = await sendlitRow(db, schoolId);
  if (!row?.newsletterDoubleOptIn || !row.newsletterFormId) return null;
  if (row.status !== "ready" || !row.encryptedTeamKey) {
    throw new SendLitApiError("SendLit is not ready", undefined, true);
  }
  return {
    formId: row.newsletterFormId,
    teamApiKey: decryptIntegrationSecret(row.encryptedTeamKey),
    server: row.server,
    confirmation: await confirmationOptions(db, schoolId),
  };
}

/** Asks SendLit to email the confirmation link. The answer is the same for
 * every address, so the form can't reveal who is on the list. The signup's
 * consent rides along and is recorded once the link is confirmed; its IP
 * also scopes the per-IP rate limit to the visitor. */
export async function sendNewsletterConfirmation(
  form: ConfirmationForm,
  input: { email: string; name?: string; consent: MarketingConsent },
  config: SendLitConfig = sendLitConfig(),
): Promise<Result<"confirmation_sent" | "subscribed">> {
  try {
    const result = await submitSendLitSignupForm(
      form.teamApiKey,
      form.formId,
      {
        email: input.email,
        ...(input.name ? { name: input.name } : {}),
        ...(input.consent.ipAddress ? { clientIp: input.consent.ipAddress } : {}),
        consent: {
          source: input.consent.source,
          ...(input.consent.wording ? { wording: input.consent.wording } : {}),
          ...(input.consent.userAgent ? { userAgent: input.consent.userAgent } : {}),
        },
        ...(form.confirmation ? { confirmation: form.confirmation } : {}),
      },
      { config: { ...config, server: form.server || config.server } },
    );
    return { ok: true, value: result.status };
  } catch (error) {
    if (error instanceof SendLitApiError && error.status === 400) {
      return {
        ok: false,
        error: createPlatformError("validation_failed", { cause: error }),
      };
    }
    if (error instanceof SendLitApiError && error.status === 429) {
      return {
        ok: false,
        error: createPlatformError("rate_limited", {
          safeDetails: { reason: "Too many signups right now. Try again later." },
          cause: error,
        }),
      };
    }
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: SIGNUPS_UNAVAILABLE },
        cause: error,
      }),
    };
  }
}

/** The visitor pressed the button on the page their confirmation link
 * opened. Works while double opt-in is off too, for links sent before. */
export async function confirmNewsletterSubscription(
  db: AppDb,
  schoolId: string,
  token: string,
  consent: Pick<MarketingConsent, "ipAddress" | "userAgent"> = {},
  config: SendLitConfig = sendLitConfig(),
): Promise<Result<{ status: "confirmed" }>> {
  const row = await sendlitRow(db, schoolId);
  const invalid: Result<{ status: "confirmed" }> = {
    ok: false,
    error: createPlatformError("validation_failed", {
      safeDetails: { reason: INVALID_LINK },
    }),
  };
  if (!row?.newsletterFormId) return invalid;
  if (row.status !== "ready" || !row.encryptedTeamKey) {
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: SIGNUPS_UNAVAILABLE },
      }),
    };
  }
  try {
    return {
      ok: true,
      value: await confirmSendLitSignup(
        decryptIntegrationSecret(row.encryptedTeamKey),
        row.newsletterFormId,
        token,
        {
          ...(consent.ipAddress ? { clientIp: consent.ipAddress } : {}),
          ...(consent.userAgent ? { userAgent: consent.userAgent } : {}),
        },
        { config: { ...config, server: row.server || config.server } },
      ),
    };
  } catch (error) {
    // 400: unknown or expired token; 404: the form is gone.
    if (
      error instanceof SendLitApiError &&
      (error.status === 400 || error.status === 404)
    ) {
      return invalid;
    }
    return {
      ok: false,
      error: createPlatformError("conflict", {
        safeDetails: { reason: SIGNUPS_UNAVAILABLE },
        cause: error,
      }),
    };
  }
}
