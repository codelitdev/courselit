import type { WidgetDefaultSettings } from "@frontlit/page-builder/models";

export type NewsletterSignupSettings = WidgetDefaultSettings & {
  title?: string;
  subtitle?: string;
  btnText?: string;
  alignment?: "left" | "center" | "right";
  successMessage?: string;
  /** Shown instead of the success message when the school uses double
   * opt-in and the person still has to confirm by email. */
  confirmationMessage?: string;
  failureMessage?: string;
};
