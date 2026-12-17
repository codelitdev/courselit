/**
 * How CourseLit plans are described when someone picks one
 * (docs/wip/plan-limits.md, sections 2 and 4). The limits themselves are the
 * deployment's settings, served in the billing catalog; only the wording
 * lives here.
 */
const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

export type CourseLitPlanKey = "pro" | "business";

/** A plan's limits; `null` is unlimited. */
export type CourseLitPlanLimits = {
  marketing_emails_month: number | null;
  storage_bytes: number | null;
  max_upload_bytes: number | null;
};

function emails(count: number | null): string {
  if (count === null) return "Unlimited marketing email";
  if (count === 0) return "No marketing email";
  return `${count.toLocaleString("en-US")} marketing emails a month`;
}

function size(bytes: number): string {
  return bytes >= GB ? `${Math.round(bytes / GB)} GB` : `${Math.round(bytes / MB)} MB`;
}

function storage(bytes: number | null): string {
  return bytes === null ? "Unlimited storage" : `${size(bytes)} of storage`;
}

function upload(bytes: number | null): string {
  return bytes === null
    ? "Upload files of any size"
    : `Upload files up to ${size(bytes)}`;
}

function allowanceLines(limits: CourseLitPlanLimits): string[] {
  return [
    emails(limits.marketing_emails_month),
    storage(limits.storage_bytes),
    upload(limits.max_upload_bytes),
  ];
}

/**
 * The line under plans that start with a free trial. A trial has its own,
 * smaller limits, not those on the plan's card, and leaves out the features
 * in `TRIAL_EXCLUDED_FEATURES` (apps/api/src/school-plan.ts).
 */
export function courseLitTrialLimitsNote(limits: CourseLitPlanLimits): string {
  const storageText =
    limits.storage_bytes === null
      ? "unlimited storage"
      : `${size(limits.storage_bytes)} of storage`;
  const uploadText =
    limits.max_upload_bytes === null
      ? "files of any size"
      : `files up to ${size(limits.max_upload_bytes)}`;
  const count = limits.marketing_emails_month;
  const emailText =
    count === null
      ? "unlimited marketing emails"
      : count === 0
        ? "no marketing emails"
        : `${count.toLocaleString("en-US")} marketing emails a month`;
  return `During the trial: ${storageText}, ${uploadText} and ${emailText}. Removing CourseLit branding, your own code and priority support start with your first payment.`;
}

/**
 * The short list shown on a plan. Without limits, only the features. Business
 * starts with "Everything in Pro", so it names a limit only where it differs
 * from Pro's.
 */
export function courseLitPlanHighlights(
  plan: CourseLitPlanKey,
  limits?: Record<CourseLitPlanKey, CourseLitPlanLimits> | null,
): string[] {
  const proAllowance = limits ? allowanceLines(limits.pro) : [];
  const allowance =
    limits && plan === "business"
      ? allowanceLines(limits.business).filter((line) => !proAllowance.includes(line))
      : proAllowance;
  return plan === "pro"
    ? [
        "Courses, downloads, communities, website and blog",
        ...allowance,
        "Remove CourseLit branding",
        "Add your own code to your site",
        "Unlimited team members",
      ]
    : [
        "Everything in Pro",
        ...allowance,
        "SCORM lessons",
        "Single sign-on (SSO) for learners",
        "Audit log",
        "Priority support",
      ];
}
