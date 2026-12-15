/**
 * The "email me about other products" box at checkout and on the free enroll
 * button. It starts ticked and the learner can untick it (the existing-customer
 * basis for marketing email). The API subscribes the learner only when it is
 * still ticked, and keeps the label they saw in their consent history.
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
