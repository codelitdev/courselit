import { majorToMinor, minorToMajor } from "@courselit/api-contract/money";
import { MAX_AMOUNT_MINOR } from "@courselit/api-contract/payment-maximums";

export type CouponState = "active" | "scheduled" | "expired" | "used_up" | "disabled";
export type CouponDuration = "once" | "repeating" | "forever";

export type Coupon = {
  id: string;
  code: string;
  discountType: "percent" | "fixed";
  percentOff: number | null;
  amountOffMinor: number | null;
  currency: string | null;
  appliesTo: "all" | "selected";
  productIds: string[];
  communityIds: string[];
  planIds: string[];
  startsAt: string | null;
  endsAt: string | null;
  maxRedemptions: number | null;
  maxRedemptionsPerCustomer: number | null;
  duration: CouponDuration;
  durationPayments: number | null;
  status: "active" | "disabled";
  state: CouponState;
  redemptions: number;
  revenueMinor: number;
  discountGivenMinor: number;
  createdAt: string;
  updatedAt: string;
};

/** What the form edits: amounts and limits as typed. */
export type CouponForm = {
  code: string;
  discountType: "percent" | "fixed";
  percentOff: string;
  amountOff: string;
  appliesTo: "all" | "selected";
  productIds: string[];
  communityIds: string[];
  planIds: string[];
  startsAt: string;
  endsAt: string;
  maxRedemptions: string;
  maxRedemptionsPerCustomer: string;
  duration: CouponDuration;
  durationPayments: string;
  status: "active" | "disabled";
};

export const EMPTY_COUPON_FORM: CouponForm = {
  code: "",
  discountType: "percent",
  percentOff: "",
  amountOff: "",
  appliesTo: "all",
  productIds: [],
  communityIds: [],
  planIds: [],
  startsAt: "",
  endsAt: "",
  maxRedemptions: "",
  maxRedemptionsPerCustomer: "",
  duration: "once",
  durationPayments: "",
  status: "active",
};

export const COUPON_STATE_LABELS: Record<CouponState, string> = {
  active: "Active",
  scheduled: "Scheduled",
  expired: "Expired",
  used_up: "Used up",
  disabled: "Disabled",
};

/** `2026-05-01T10:30` for a datetime-local input, in the viewer's time zone. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date.toISOString();
}

export function couponToForm(coupon: Coupon, currency: string): CouponForm {
  return {
    code: coupon.code,
    discountType: coupon.discountType,
    percentOff: coupon.percentOff === null ? "" : String(coupon.percentOff),
    amountOff:
      coupon.amountOffMinor === null
        ? ""
        : String(minorToMajor(coupon.amountOffMinor, coupon.currency ?? currency)),
    appliesTo: coupon.appliesTo,
    productIds: coupon.productIds,
    communityIds: coupon.communityIds,
    planIds: coupon.planIds,
    startsAt: toLocalInput(coupon.startsAt),
    endsAt: toLocalInput(coupon.endsAt),
    maxRedemptions: coupon.maxRedemptions === null ? "" : String(coupon.maxRedemptions),
    maxRedemptionsPerCustomer:
      coupon.maxRedemptionsPerCustomer === null
        ? ""
        : String(coupon.maxRedemptionsPerCustomer),
    duration: coupon.duration,
    durationPayments:
      coupon.durationPayments === null ? "" : String(coupon.durationPayments),
    status: coupon.status,
  };
}

function optionalCount(value: string): number | null | "invalid" {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : "invalid";
}

/** A coupon form field that can show its own error. */
export type CouponField = "code" | "value" | "durationPayments" | "endsAt" | "limits" | "targets";

export type CouponFormErrors = Partial<Record<CouponField, string>>;

/** The form fields an edit touches, so their errors clear as the creator fixes them. */
export function couponFieldsOf(next: Partial<CouponForm>): CouponField[] {
  const fields = new Set<CouponField>();
  if ("code" in next) fields.add("code");
  if ("percentOff" in next || "amountOff" in next || "discountType" in next) fields.add("value");
  if ("durationPayments" in next || "duration" in next) fields.add("durationPayments");
  if ("startsAt" in next || "endsAt" in next) fields.add("endsAt");
  if ("maxRedemptions" in next || "maxRedemptionsPerCustomer" in next) fields.add("limits");
  if ("productIds" in next || "communityIds" in next || "planIds" in next || "appliesTo" in next)
    fields.add("targets");
  return [...fields];
}

/** The API body for a form, or every problem to show, each keyed by its field. */
export function formToBody(
  form: CouponForm,
  currency: string,
  /** A new code must still be usable; an existing one may be ended early. */
  { creating = false, now = new Date() }: { creating?: boolean; now?: Date } = {},
):
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; error: string; errors: CouponFormErrors } {
  const errors: CouponFormErrors = {};
  const code = form.code.trim();
  if (!/^[A-Za-z0-9_-]{3,40}$/.test(code)) {
    errors.code = "Use 3 to 40 letters, digits, - or _ for the code.";
  }
  let percentOff: number | null = null;
  let amountOffMinor: number | null = null;
  if (form.discountType === "percent") {
    percentOff = Number(form.percentOff);
    if (!Number.isInteger(percentOff) || percentOff < 1 || percentOff > 100) {
      errors.value = "Enter a whole percentage from 1 to 100.";
    }
  } else {
    amountOffMinor = majorToMinor(Number(form.amountOff), currency);
    if (Number(form.amountOff) > 0 && (amountOffMinor ?? Infinity) > MAX_AMOUNT_MINOR) {
      errors.value = API_ERRORS.coupon_amount_too_large!;
    } else if (!form.amountOff.trim() || amountOffMinor === null || amountOffMinor <= 0) {
      errors.value = "Enter the amount to take off.";
    }
  }
  const maxRedemptions = optionalCount(form.maxRedemptions);
  const maxRedemptionsPerCustomer = optionalCount(form.maxRedemptionsPerCustomer);
  if (maxRedemptions === "invalid" || maxRedemptionsPerCustomer === "invalid") {
    errors.limits = "Limits must be whole numbers above zero, or empty.";
  }
  let durationPayments: number | null = null;
  if (form.duration === "repeating") {
    durationPayments = Number(form.durationPayments);
    if (
      !Number.isInteger(durationPayments) ||
      durationPayments < 2 ||
      durationPayments > 120
    ) {
      errors.durationPayments = "Enter how many payments to discount (2 to 120).";
    }
  }
  const startsAt = fromLocalInput(form.startsAt);
  const endsAt = fromLocalInput(form.endsAt);
  if (startsAt && endsAt && endsAt <= startsAt) {
    errors.endsAt = "The end date must be after the start date.";
  } else if (creating && endsAt && new Date(endsAt) <= now) {
    errors.endsAt = "The end date has already passed.";
  }
  if (
    form.appliesTo === "selected" &&
    form.productIds.length + form.communityIds.length + form.planIds.length === 0
  ) {
    errors.targets = "Choose at least one product, community or plan.";
  }
  const first = Object.values(errors)[0];
  if (first) return { ok: false, error: first, errors };
  return {
    ok: true,
    body: {
      code,
      discountType: form.discountType,
      percentOff,
      amountOffMinor,
      appliesTo: form.appliesTo,
      productIds: form.appliesTo === "selected" ? form.productIds : [],
      communityIds: form.appliesTo === "selected" ? form.communityIds : [],
      planIds: form.appliesTo === "selected" ? form.planIds : [],
      startsAt,
      endsAt,
      maxRedemptions,
      maxRedemptionsPerCustomer,
      duration: form.duration,
      durationPayments,
      status: form.status,
    },
  };
}

const API_ERRORS: Record<string, string> = {
  coupon_code_taken: "Another code already uses this name.",
  coupon_amount_invalid: "This amount can't be charged in your currency.",
  coupon_amount_too_large: "This amount is too large. Enter a smaller one.",
  coupon_targets_required: "Choose at least one product, community or plan.",
  coupon_product_not_found: "One of the chosen products no longer exists.",
  coupon_community_not_found: "One of the chosen communities no longer exists.",
  coupon_plan_not_found: "One of the chosen plans no longer exists.",
  coupon_window_invalid: "The end date must be after the start date.",
};

export function couponApiError(body: unknown, fallback: string): string {
  const reason = (body as { details?: { reason?: string } } | null)?.details?.reason;
  return (reason && API_ERRORS[reason]) || fallback;
}

/** "20% off" or "$5.00 off", plus which payments. */
export function describeDiscount(
  coupon: Pick<
    Coupon,
    | "discountType"
    | "percentOff"
    | "amountOffMinor"
    | "currency"
    | "duration"
    | "durationPayments"
  >,
  formatAmount: (amountMinor: number, currency: string) => string,
  fallbackCurrency: string,
): string {
  const amount =
    coupon.discountType === "percent"
      ? `${coupon.percentOff}% off`
      : `${formatAmount(coupon.amountOffMinor ?? 0, coupon.currency ?? fallbackCurrency)} off`;
  const payments =
    coupon.duration === "forever"
      ? "every payment"
      : coupon.duration === "repeating"
        ? `first ${coupon.durationPayments} payments`
        : "first payment";
  return `${amount}, ${payments}`;
}
