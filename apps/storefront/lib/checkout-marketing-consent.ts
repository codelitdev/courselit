/**
 * The optional "email me news and offers" box at checkout. It starts
 * unticked; the API subscribes the learner only when it was ticked, and keeps
 * the label they saw as the wording of their consent.
 */

type Translate = (
  key: "marketingConsent" | "marketingConsentWithoutSchool",
  values?: { school: string },
) => string;

/** The box's label: names the school when it has a name. */
export function marketingConsentLabel(t: Translate, schoolName?: string | null): string {
  const school = schoolName?.trim();
  return school
    ? t("marketingConsent", { school })
    : t("marketingConsentWithoutSchool");
}

/** What the checkout POST carries about the box. The wording goes along only
 * with a ticked box, since an unticked one records nothing. */
export function checkoutMarketingConsentBody(
  checked: boolean,
  wording: string,
): { marketingConsent: boolean; consentWording?: string } {
  const text = wording.trim();
  return checked && text
    ? { marketingConsent: true, consentWording: text }
    : { marketingConsent: checked };
}
