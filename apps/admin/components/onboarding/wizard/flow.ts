/**
 * Pure logic for the setup wizard: step flow, validation, subdomain rules,
 * draft (de)serialization and copy helpers. No React, no fetch, so it can be
 * unit tested in isolation.
 */

import type { MediaRef } from "@courselit/api-contract";
import { formatMoney, majorToMinor, priceDecimals } from "@courselit/api-contract/money";
import { schoolNameSchema } from "@courselit/api-contract/school-name";
import { slugify } from "@courselit/api-contract/slugs";
import { createLearnerTranslator } from "@courselit/learner-i18n";
import {
  LEARNER_LOCALE_LABELS,
  LEARNER_LOCALES,
  resolveLearnerLocale,
} from "@courselit/learner-i18n/locales";
import currencyList from "@/data/currencies.json";
import {
  type CreatorProfile,
  emptyCreatorProfile,
  parseCreatorProfile,
} from "@/lib/creator-profile";

export type WizardStep =
  | "about"
  | "school"
  | "offer"
  | "build"
  | "brand"
  | "plan"
  | "live";

/** The steps the API stores. `about` happens before a school exists. */
export type ServerStep = Exclude<WizardStep, "about">;

export type OfferKind = "course" | "community" | "download";
export type PriceMode = "free" | "paid";
export type LessonKind = "text" | "video";
export type JoinMode = "any" | "request";
export type PlanId = "pro" | "business";
export type BillingInterval = "month" | "year";

export type FlowEnv = {
  /** The user has no school yet, so the wizard starts with "About you". */
  firstRun: boolean;
  /** Hosted CourseLit (a plan is needed to go live). */
  hosted: boolean;
  /** An offer was chosen (the "Set up the offer" step exists). */
  hasOffer: boolean;
};

export function buildFlow(env: FlowEnv): WizardStep[] {
  const flow: WizardStep[] = [];
  if (env.firstRun) flow.push("about");
  flow.push("school", "offer");
  if (env.hasOffer) flow.push("build");
  flow.push("brand");
  if (env.hosted) flow.push("plan");
  flow.push("live");
  return flow;
}

export function nextStep(flow: WizardStep[], step: WizardStep): WizardStep {
  const index = flow.indexOf(step);
  if (index < 0) return flow[0];
  return flow[Math.min(index + 1, flow.length - 1)];
}

export function previousStep(flow: WizardStep[], step: WizardStep): WizardStep {
  const index = flow.indexOf(step);
  if (index <= 0) return flow[0];
  return flow[index - 1];
}

export type StepperGroup = {
  key: "you" | "school" | "offer" | "site" | "plan" | "live";
  label: string;
  steps: WizardStep[];
};

export function stepperGroups(
  env: Pick<FlowEnv, "firstRun" | "hosted">,
): StepperGroup[] {
  const groups: Array<StepperGroup & { show: boolean }> = [
    { key: "you", label: "You", steps: ["about"], show: env.firstRun },
    { key: "school", label: "School", steps: ["school"], show: true },
    { key: "offer", label: "First offer", steps: ["offer", "build"], show: true },
    { key: "site", label: "Your site", steps: ["brand"], show: true },
    { key: "plan", label: "Plan", steps: ["plan"], show: env.hosted },
    { key: "live", label: "Live", steps: ["live"], show: true },
  ];
  return groups.filter((group) => group.show).map(({ show: _show, ...rest }) => rest);
}

/**
 * Whether the step bar shows "Plan". A school on its trial (or already paid)
 * skips the plan picker, so showing the step would promise one that never
 * comes: a first school always gets the trial, and once a school exists its
 * own status decides. The step stays once the wizard has been on it, so the
 * count doesn't drop from "5 of 5" to "4 of 4" on the last screen.
 */
export function showsPlanStep(env: {
  hosted: boolean;
  firstRun: boolean;
  schoolKnown: boolean;
  siteOnline: boolean;
  step: WizardStep;
  /** The wizard has shown the step, so the last screen keeps counting it. */
  planVisited?: boolean;
}): boolean {
  if (!env.hosted) return false;
  if (env.step === "plan" || env.planVisited) return true;
  return env.schoolKnown ? !env.siteOnline : !env.firstRun;
}

export function stepperIndex(groups: StepperGroup[], step: WizardStep): number {
  return Math.max(
    0,
    groups.findIndex((group) => group.steps.includes(step)),
  );
}

/**
 * Whether a step-bar group reads as done. Plan counts as done only once the
 * school is covered by a plan: a setup saved while the school still waits for
 * one passes the Plan step without showing it.
 */
export function stepperGroupDone(
  group: Pick<StepperGroup, "key">,
  index: number,
  current: number,
  env: { siteOnline: boolean },
): boolean {
  if (index >= current) return false;
  return group.key !== "plan" || env.siteOnline;
}

/**
 * The name "Finish later" saves from "About you", so leaving keeps what was
 * typed; null when there is nothing to save.
 */
export function nameToSaveOnLeave(step: WizardStep, typed: string): string | null {
  if (step !== "about") return null;
  return typed.trim() || null;
}

/**
 * What "I've connected them" says when payments still can't be used: the
 * check ran (`false`) or couldn't run (`null`). Nothing once they are connected.
 */
export function paymentsRecheckMessage(connected: boolean | null): string | null {
  if (connected === true) return null;
  if (connected === false)
    return "Payments still aren't connected. Save your Stripe or Razorpay keys in the other tab, then check again.";
  return "We couldn't check your payment settings. Please try again.";
}

/** The step to store on the server. The pre-school "about" step is never stored. */
export function toServerStep(step: WizardStep): ServerStep {
  return step === "about" ? "school" : step;
}

/**
 * Where a stored step resumes in the current flow. A stored `build` without an
 * offer falls forward to `brand`; a stored `plan` on a non-hosted deployment
 * falls forward to `live`.
 */
export function resolveResumeStep(
  stored: ServerStep,
  env: Pick<FlowEnv, "hosted" | "hasOffer">,
): WizardStep {
  if (stored === "build" && !env.hasOffer) return "brand";
  if (stored === "plan" && !env.hosted) return "live";
  // A school that already exists never resumes on the school-name form.
  if (stored === "school") return "offer";
  return stored;
}

// ---------------------------------------------------------------- addresses

/** 3 to 63 lowercase letters, digits and single hyphens, no edge hyphens. */
export const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9]|-(?!-)){1,61}[a-z0-9]$/;

export function isValidSubdomain(value: string): boolean {
  return SUBDOMAIN_RE.test(value);
}

/** The subdomain suggested for a school's name. */
export function subdomainFromName(name: string): string {
  return slugify(name, 63);
}

/**
 * What the subdomain input lets a person type: lowercase letters, digits,
 * hyphens. Spaces and underscores become hyphens, as in the address made
 * from the school name; anything else is dropped.
 */
export function sanitizeSubdomainInput(value: string): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 63);
}

export type SubdomainStatus = "idle" | "checking" | "ok" | "taken" | "invalid";

/** Whether a check result makes the school form submittable. */
export function canSubmitSubdomain(status: SubdomainStatus, value: string): boolean {
  return status === "ok" && isValidSubdomain(value);
}

/** Example custom domain for the "Have your own domain?" hint. */
export function domainExample(subdomain: string): string {
  return (subdomain || "yourschool").replace(/-/g, "");
}

// ------------------------------------------------------------- locale prefill

export type CurrencyOption = { value: string; name: string; label: string };

/**
 * Every currency Settings › Payments offers (the same `data/currencies.json`),
 * sorted by code, so a school can start in the currency it will sell in.
 */
export const CURRENCIES: CurrencyOption[] = (
  currencyList as Array<{ isoCode: string; name: string }>
)
  .map((item) => ({
    value: item.isoCode,
    name: item.name,
    label: `${item.isoCode}, ${item.name}`,
  }))
  .sort((a, b) => a.value.localeCompare(b.value));

/**
 * The currencies matching what was typed: by code or by name, ignoring case
 * and accents. An exact code comes first, then codes that start with the
 * text, then names that contain it.
 */
export function filterCurrencies(
  query: string,
  options: readonly CurrencyOption[] = CURRENCIES,
): CurrencyOption[] {
  const fold = (value: string) =>
    value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const text = fold(query.trim());
  if (!text) return [...options];
  const rank = (option: CurrencyOption): number => {
    const code = option.value.toLowerCase();
    if (code === text) return 0;
    if (code.startsWith(text)) return 1;
    if (fold(option.name).includes(text) || fold(option.label).includes(text)) return 2;
    return -1;
  };
  return options
    .map((option) => ({ option, rank: rank(option) }))
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.option);
}

/** The learner-side languages, each named in its own language. */
export const LANGUAGES = LEARNER_LOCALES.map((value) => ({
  value,
  label: LEARNER_LOCALE_LABELS[value],
}));

const EURO_REGIONS = new Set([
  "DE",
  "FR",
  "ES",
  "IT",
  "NL",
  "PT",
  "IE",
  "AT",
  "BE",
  "FI",
  "GR",
  "SK",
  "SI",
  "LT",
  "LV",
  "EE",
  "LU",
  "MT",
  "CY",
  "HR",
]);
const REGION_CURRENCY: Record<string, string> = {
  US: "USD",
  GB: "GBP",
  IN: "INR",
  AU: "AUD",
  CA: "CAD",
  NZ: "NZD",
  JP: "JPY",
  BR: "BRL",
  MX: "MXN",
  SG: "SGD",
  ZA: "ZAR",
  CH: "CHF",
  SE: "SEK",
  NO: "NOK",
  DK: "DKK",
  PL: "PLN",
  AE: "AED",
  NG: "NGN",
  KE: "KES",
  ID: "IDR",
  PH: "PHP",
  MY: "MYR",
};

export function parseLocaleTag(tag: string | undefined | null): {
  language: string;
  region: string | null;
} {
  const parts = String(tag ?? "en-US").split(/[-_]/);
  const language = (parts[0] || "en").toLowerCase();
  const region = parts.find((part, index) => index > 0 && /^[A-Za-z]{2}$/.test(part));
  return { language, region: region ? region.toUpperCase() : null };
}

/** Currency and language prefilled from the browser, limited to the supported lists. */
export function detectLocaleDefaults(tag: string | undefined | null): {
  currency: string;
  language: string;
} {
  const { region } = parseLocaleTag(tag);
  // `pt-PT` and `pt` become `pt-BR`; an unsupported language becomes English.
  const supportedLanguage = resolveLearnerLocale(tag ?? undefined);
  const currency = region
    ? EURO_REGIONS.has(region)
      ? "EUR"
      : (REGION_CURRENCY[region] ?? "USD")
    : "USD";
  return {
    currency: CURRENCIES.some((item) => item.value === currency) ? currency : "USD",
    language: supportedLanguage,
  };
}

// -------------------------------------------------------------------- uploads

export type UploadedFile = {
  /** Client-side id, stable across the draft. */
  id: string;
  name: string;
  size: number;
  mediaId: string | null;
  url: string | null;
  thumbnailUrl: string | null;
  mimeType: string;
  status: "uploading" | "done" | "error";
  pct: number;
  error?: string;
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function uploadedToMediaRef(file: UploadedFile): MediaRef | null {
  if (!file.url || !file.mediaId) return null;
  return {
    mediaId: file.mediaId,
    url: file.url,
    ...(file.thumbnailUrl ? { thumbnailUrl: file.thumbnailUrl } : {}),
    fileName: file.name,
    mimeType: file.mimeType,
    byteSize: file.size,
  };
}

// ----------------------------------------------------------------- wizard data

export type CourseDraft = {
  title: string;
  description: string;
  cover: UploadedFile | null;
  lessonTitle: string;
  lessonKind: LessonKind;
  lessonBody: string;
  video: UploadedFile | null;
};

export type CommunityDraft = {
  name: string;
  description: string;
  join: JoinMode;
  question: string;
  welcome: string;
};

export type DownloadDraft = {
  title: string;
  description: string;
  files: UploadedFile[];
  /**
   * A free download people get by entering their email (#1013): saved with
   * the product's lead-magnet setting on and its one free plan.
   */
  leadMagnet: boolean;
};

export type BrandDraft = {
  themeId: string;
  tagline: string;
  logo: UploadedFile | null;
};

/** Server-side ids of what the wizard already created, so re-saving updates in place. */
export type OfferRefs = {
  productId?: string;
  productSlug?: string;
  communityId?: string;
  sectionId?: string;
  lessonId?: string;
  lessonType?: LessonKind;
  /** The lesson's content version, sent back when the wizard updates it. */
  lessonContentVersion?: number;
  /** Client file id -> created file lesson id (download products). */
  fileLessons?: Record<string, string>;
  planId?: string;
  /** What `planId` is. Drafts from before paid plans only ever made free ones. */
  planKind?: "free" | "paid";
  /** The paid plan's price, so re-saving only changes it when it changed. */
  planAmountMinor?: number;
  planCurrency?: string;
  /** Set when the school went live: whether the offer was published with it. */
  published?: boolean;
};

export type WizardData = {
  /** The optional "about you" answers (#1018). */
  profile: CreatorProfile;
  school: string;
  subdomain: string;
  subdomainTouched: boolean;
  currency: string;
  locale: string;
  offer: OfferKind | null;
  price: PriceMode;
  /** The paid offer's one-time price in major units, as typed. */
  amount: string;
  course: CourseDraft;
  community: CommunityDraft;
  download: DownloadDraft;
  brand: BrandDraft;
  plan: { plan: PlanId; interval: BillingInterval };
  refs: OfferRefs;
};

export const DEFAULT_COMMUNITY_QUESTION = "What do you want to make?";
export const DEFAULT_THEME_ID = "classic";

export function emptyWizardData(defaults?: {
  currency?: string;
  language?: string;
}): WizardData {
  return {
    profile: emptyCreatorProfile(),
    school: "",
    subdomain: "",
    subdomainTouched: false,
    currency: defaults?.currency ?? "USD",
    locale: defaults?.language ?? "en",
    offer: null,
    price: "free",
    amount: "",
    course: {
      title: "",
      description: "",
      cover: null,
      lessonTitle: "",
      lessonKind: "text",
      lessonBody: "",
      video: null,
    },
    community: {
      name: "",
      description: "",
      join: "any",
      question: DEFAULT_COMMUNITY_QUESTION,
      welcome: "",
    },
    download: { title: "", description: "", files: [], leadMagnet: false },
    brand: { themeId: DEFAULT_THEME_ID, tagline: "", logo: null },
    plan: { plan: "pro", interval: "month" },
    refs: {},
  };
}

// ------------------------------------------------------------------ validation

export type FieldErrors = Partial<
  Record<
    | "name"
    | "school"
    | "subdomain"
    | "title"
    | "question"
    | "files"
    | "price",
    string
  >
>;

export const ERROR_COPY = {
  name: "Add your name so learners know who's teaching.",
  school: "Give your school a name.",
  schoolLink:
    "School names can't include a web or email address. It appears in every email your learners get.",
  schoolLong: "Keep your school's name to 80 characters or fewer.",
  courseTitle: "Give your course a title.",
  communityName: "Give your community a name.",
  question: "Add the question applicants answer.",
  downloadTitle: "Give your download a title.",
  files: "Add at least one file.",
  price: "Enter a price greater than zero.",
  subdomain: "Use 3 to 63 lowercase letters, numbers and single hyphens.",
  subdomainTaken: "That address is taken. Pick another.",
} as const;

const blank = (value: string | null | undefined) => !String(value ?? "").trim();

export function validateAbout(name: string): FieldErrors {
  return blank(name) ? { name: ERROR_COPY.name } : {};
}

export function validateSchool(
  data: Pick<WizardData, "school" | "subdomain">,
  availability: SubdomainStatus,
): FieldErrors {
  const errors: FieldErrors = {};
  if (blank(data.school)) errors.school = ERROR_COPY.school;
  else {
    // The same rule the API applies (S14): the name goes into email subjects.
    const checked = schoolNameSchema.safeParse(data.school);
    if (!checked.success) {
      errors.school =
        data.school.trim().length > 80 ? ERROR_COPY.schoolLong : ERROR_COPY.schoolLink;
    }
  }
  if (!isValidSubdomain(data.subdomain)) errors.subdomain = ERROR_COPY.subdomain;
  else if (availability === "taken") errors.subdomain = ERROR_COPY.subdomainTaken;
  return errors;
}

export function validateBuild(
  data: WizardData,
  options: {
    paymentsConnected?: boolean | null;
    /** The school has no plan yet, so files can't be added until it has one. */
    uploadsNeedPlan?: boolean;
  } = {},
): FieldErrors {
  const errors: FieldErrors = {};
  // A price is asked for only once payments are connected.
  if (data.offer && isPaidOffer(data) && options.paymentsConnected === true) {
    const price = parsePriceInput(data.amount, data.currency);
    if (!price.ok) errors.price = price.error;
  }
  if (data.offer === "course") {
    if (blank(data.course.title)) errors.title = ERROR_COPY.courseTitle;
  } else if (data.offer === "community") {
    if (blank(data.community.name)) errors.title = ERROR_COPY.communityName;
    if (data.community.join === "request" && blank(data.community.question)) {
      errors.question = ERROR_COPY.question;
    }
  } else if (data.offer === "download") {
    if (blank(data.download.title)) errors.title = ERROR_COPY.downloadTitle;
    if (
      !options.uploadsNeedPlan &&
      !data.download.files.some((file) => file.status === "done")
    ) {
      errors.files = ERROR_COPY.files;
    }
  }
  return errors;
}

export function validateStep(
  step: WizardStep,
  data: WizardData,
  extras: {
    name: string;
    availability: SubdomainStatus;
    paymentsConnected?: boolean | null;
    uploadsNeedPlan?: boolean;
  },
): FieldErrors {
  switch (step) {
    case "about":
      return validateAbout(extras.name);
    case "school":
      return validateSchool(data, extras.availability);
    case "build":
      return validateBuild(data, {
        paymentsConnected: extras.paymentsConnected,
        uploadsNeedPlan: extras.uploadsNeedPlan,
      });
    default:
      return {};
  }
}

/** True while a file the form depends on is still uploading. */
export function hasUploadsInFlight(data: WizardData): boolean {
  const files: Array<UploadedFile | null> = [
    data.course.cover,
    data.course.video,
    data.brand.logo,
    ...data.download.files,
  ];
  return files.some((file) => file?.status === "uploading");
}

// --------------------------------------------------------------- offer helpers

export function offerTitle(data: WizardData): string {
  if (data.offer === "course") return data.course.title.trim();
  if (data.offer === "community") return data.community.name.trim();
  if (data.offer === "download") return data.download.title.trim();
  return "";
}

export function offerTitleOr(data: WizardData): string {
  return (
    offerTitle(data) ||
    (data.offer === "course"
      ? "Your course"
      : data.offer === "community"
        ? "Your community"
        : data.offer === "download"
          ? "Your download"
          : "")
  );
}

/**
 * {@link offerTitleOr} for the middle of a sentence: a typed name stays as
 * typed, the placeholder is lower case ("…, your course is saved as a draft").
 */
export function offerTitleInSentence(data: WizardData): string {
  return offerTitle(data) || offerTitleOr(data).toLowerCase();
}

export function offerDescription(data: WizardData): string {
  if (data.offer === "course") return data.course.description.trim();
  if (data.offer === "community") return data.community.description.trim();
  if (data.offer === "download") return data.download.description.trim();
  return "";
}

export function isPaidOffer(data: Pick<WizardData, "offer" | "price">): boolean {
  return Boolean(data.offer) && data.price === "paid";
}

/** Community pricing is chosen on the community form; courses and downloads on their own. */
export function offerSharePath(data: WizardData): string {
  if (data.offer === "community") return "/join";
  if (data.offer === "course" || data.offer === "download") {
    const slug =
      data.refs.productSlug ||
      slugify(offerTitle(data)) ||
      (data.offer === "course" ? "your-course" : "your-download");
    return `/p/${slug}`;
  }
  return "";
}

export function shareLabel(offer: OfferKind | null): string {
  if (offer === "course") return "Share your course";
  if (offer === "community") return "Share your community's join page";
  return "Share your download";
}

export function buildCopy(
  offer: OfferKind | null,
  options: { leadMagnet?: boolean; uploadsNeedPlan?: boolean } = {},
): {
  eyebrow: string;
  title: string;
  sub: string;
} {
  if (offer === "download" && options.uploadsNeedPlan) {
    return {
      ...buildCopy(offer, { leadMagnet: options.leadMagnet }),
      sub: options.leadMagnet
        ? "Describe it now and add its files once you've chosen a plan. People enter their email to get them and join your contacts."
        : "Describe it and set a price now. You can add its files once you've chosen a plan.",
    };
  }
  if (offer === "download" && options.leadMagnet) {
    return {
      eyebrow: "Your free download",
      title: "Set up your free download",
      sub: "Upload your files. People enter their email to get them and join your contacts.",
    };
  }
  switch (offer) {
    case "course":
      return {
        eyebrow: "Your first course",
        title: "Set up your course",
        sub: "Add the basics and one lesson. You can add more lessons later.",
      };
    case "community":
      return {
        eyebrow: "Your community",
        title: "Set up your community",
        sub: "Decide who can join and what it costs. You can add spaces later.",
      };
    case "download":
      return {
        eyebrow: "Your first download",
        title: "Set up your download",
        sub: "Upload your files and set a price.",
      };
    default:
      return { eyebrow: "", title: "", sub: "" };
  }
}

/** The longest tagline the homepage headline takes. */
export const TAGLINE_MAX = 90;

/** Why the tagline can't be saved yet: it is over the limit. Text is never cut. */
export function taglineError(tagline: string): string | null {
  return tagline.length > TAGLINE_MAX
    ? `Shorten your tagline to ${TAGLINE_MAX} characters or fewer.`
    : null;
}

export function paidNoteKind(offer: OfferKind | null): string {
  return offer === "community" ? "membership plan" : "price";
}

// ---------------------------------------------------------------- offer choice

/** The First offer tiles: the three offer kinds plus a free download for emails. */
export type OfferChoice = OfferKind | "lead_magnet";

export function isLeadMagnetOffer(
  data: Pick<WizardData, "offer" | "price" | "download">,
): boolean {
  return data.offer === "download" && data.price === "free" && data.download.leadMagnet;
}

export function offerChoiceOf(
  data: Pick<WizardData, "offer" | "price" | "download">,
): OfferChoice | null {
  if (!data.offer) return null;
  return isLeadMagnetOffer(data) ? "lead_magnet" : data.offer;
}

export type OfferSuggestion = {
  choice: OfferChoice;
  /** The price to start the offer with, when the answers say which. */
  price: PriceMode | null;
  /** Extra guidance shown on the First offer step, e.g. for coaches. */
  note: string | null;
};

export const COACHING_NOTE =
  "Coaching or 1:1 sessions? Sell them as a paid course and add a Live session block to a lesson for each call. Learners see the meeting link once they've paid.";

/**
 * The First offer the "about you" answers point to (#1018), or null without
 * answers. Coaching has no product type of its own, so it maps to a paid
 * course with live sessions. Someone just starting who sells downloads gets
 * a free download for emails, to grow a list first.
 */
export function suggestOffer(profile: CreatorProfile): OfferSuggestion | null {
  const products = profile.sell.filter(
    (kind): kind is OfferKind => kind !== "coaching",
  );
  const coaching = profile.sell.includes("coaching");
  const note = coaching ? COACHING_NOTE : null;
  if (!products.length) {
    return coaching ? { choice: "course", price: "paid", note } : null;
  }
  if (products.includes("download") && profile.audience === "none") {
    return { choice: "lead_magnet", price: "free", note };
  }
  let choice: OfferKind;
  if (products.length === 1) choice = products[0];
  else if (profile.audience === "large" && products.includes("community")) {
    choice = "community";
  } else {
    choice = (["course", "community", "download"] as const).find((kind) =>
      products.includes(kind),
    )!;
  }
  return { choice, price: coaching && choice === "course" ? "paid" : null, note };
}

/**
 * What picking a First offer tile changes. Switching between a download and a
 * free download for emails keeps the same product; any other switch starts
 * over (a community keeps the school's community). The first pick takes the
 * suggested price; a new community gets starter copy.
 */
export function pickOfferPatch(
  current: WizardData,
  choice: OfferChoice,
  options: { schoolName: string; suggestion?: OfferSuggestion | null },
): Partial<WizardData> {
  const offer: OfferKind = choice === "lead_magnet" ? "download" : choice;
  const next: Partial<WizardData> = {
    offer,
    refs:
      current.offer === offer ? current.refs : { communityId: current.refs.communityId },
  };
  if (choice === "lead_magnet") {
    next.price = "free";
    next.download = { ...current.download, leadMagnet: true };
  } else {
    if (offer === "download") next.download = { ...current.download, leadMagnet: false };
    const suggested =
      !current.offer && options.suggestion?.choice === choice
        ? options.suggestion.price
        : null;
    if (suggested) next.price = suggested;
  }
  const name = options.schoolName.trim() || "your school";
  if (offer === "community" && !current.community.name) {
    // Stored as the school's own content, so in the school's language.
    const { t } = createLearnerTranslator(current.locale);
    next.community = {
      ...current.community,
      name: t("layout.siteDefaults.communityName", { school: name }),
      description: t("layout.siteDefaults.communityDescription", { school: name }),
      welcome: t("layout.siteDefaults.communityWelcome"),
    };
  }
  return next;
}

// ------------------------------------------------------------------- homepage

/**
 * The homepage hero's headline, as the storefront's Home hero block renders
 * it: the tagline, else the school's name once there is an offer, else no
 * hero at all.
 */
export function homeHeadline(
  tagline: string,
  schoolName: string,
  hasOffer: boolean,
): string {
  return tagline.trim() || (hasOffer ? schoolName.trim() : "");
}

// -------------------------------------------------------------------- pricing

export type PriceInput =
  | { ok: true; amount: number; amountMinor: number }
  | { ok: false; error: string };

/** The typed price as a one-time amount in the school's currency. */
export function parsePriceInput(value: string, currency: string): PriceInput {
  const text = String(value ?? "").trim();
  const amount = Number(text);
  if (!text || !Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: ERROR_COPY.price };
  }
  const decimals = priceDecimals(currency);
  const scaled = amount * 10 ** decimals;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-6) {
    return {
      ok: false,
      error:
        decimals === 0
          ? `${currency} prices are whole numbers.`
          : `Use at most ${decimals} decimal places for ${currency}.`,
    };
  }
  const amountMinor = majorToMinor(amount, currency);
  if (!amountMinor) return { ok: false, error: ERROR_COPY.price };
  return { ok: true, amount, amountMinor };
}

/** The plan the saved offer should have. `none` keeps a paid offer hidden. */
export type DesiredPlan =
  | { kind: "free" }
  | { kind: "paid"; amount: number; amountMinor: number; currency: string }
  | { kind: "none" };

export function desiredPlan(data: WizardData, paymentsConnected: boolean): DesiredPlan {
  if (!isPaidOffer(data)) return { kind: "free" };
  if (!paymentsConnected) return { kind: "none" };
  const price = parsePriceInput(data.amount, data.currency);
  if (!price.ok) return { kind: "none" };
  return {
    kind: "paid",
    amount: price.amount,
    amountMinor: price.amountMinor,
    currency: data.currency,
  };
}

/**
 * How to bring the saved plan in line with the wanted one: keep it, create
 * one, change its price, or archive it (and create a new one when the kind
 * changed). A plan without a stored kind is a free one from an older draft.
 */
export function planAction(
  refs: Pick<OfferRefs, "planId" | "planKind" | "planAmountMinor" | "planCurrency">,
  desired: DesiredPlan,
): "keep" | "create" | "update" | "archive" | "replace" {
  if (!refs.planId) return desired.kind === "none" ? "keep" : "create";
  if (desired.kind === "none") return "archive";
  const current = refs.planKind ?? "free";
  if (current !== desired.kind) return "replace";
  if (
    desired.kind === "paid" &&
    (refs.planAmountMinor !== desired.amountMinor || refs.planCurrency !== desired.currency)
  ) {
    return "update";
  }
  return "keep";
}

/**
 * Whether the saved offer goes live with the school: a free offer always, a
 * paid one once it has a paid plan (which needs payments connected).
 */
export function offerPublishable(data: Pick<WizardData, "offer" | "price" | "refs">): boolean {
  if (!data.offer) return false;
  if (!isPaidOffer(data)) return true;
  return data.refs.planKind === "paid" && Boolean(data.refs.planId);
}

/** The typed price of a paid offer for people to read, e.g. "$49". */
export function offerPriceLabel(data: Pick<WizardData, "offer" | "price" | "amount" | "currency">): string | null {
  if (!isPaidOffer(data)) return null;
  const price = parsePriceInput(data.amount, data.currency);
  return price.ok ? formatMoney(price.amountMinor, data.currency, { compact: true }) : null;
}

/** The toast after the offer is saved. A paid offer without a price stays hidden. */
export function offerSavedToast(data: WizardData): string {
  const title = offerTitleOr(data);
  return isHiddenPaidOffer(data)
    ? `${title} is saved as a draft. Add a price and publish it from your dashboard`
    : data.offer === "course" && !wantsCourseLesson(data)
      ? `${title} is saved. It goes live with your school once it has a live lesson`
      : data.offer === "download" && !hasDownloadFile(data)
        ? `${title} is saved as a draft. Add its files after choosing a plan`
        : `${title} is saved. It goes live with your school`;
}

/** Whether the course step has a first lesson with something in it, saved live. */
export function wantsCourseLesson(data: Pick<WizardData, "course">): boolean {
  const { lessonKind, lessonBody, video } = data.course;
  return lessonKind === "video" ? Boolean(video?.mediaId) : Boolean(lessonBody.trim());
}

/** A course that stayed a draft because it has no live lesson (#1353). */
export function courseWaitsForLesson(data: WizardData): boolean {
  return data.offer === "course" && data.refs.published === false && !isHiddenPaidOffer(data);
}

/** Whether the download step has an uploaded file. */
function hasDownloadFile(data: Pick<WizardData, "download">): boolean {
  return data.download.files.some((file) => file.status === "done");
}

/** A download that stayed a draft because it has no files (#1393). */
export function downloadWaitsForFiles(data: WizardData): boolean {
  return (
    data.offer === "download" && data.refs.published === false && !isHiddenPaidOffer(data)
  );
}

/** A paid offer that goes live without a price: it is saved, hidden. */
export function isHiddenPaidOffer(data: Pick<WizardData, "offer" | "price" | "refs">): boolean {
  return isPaidOffer(data) && !offerPublishable(data);
}

/**
 * Where "See it as a learner" goes on the "You're live" step: the live page
 * once the offer is published, an owner preview of an unpublished course, or
 * nothing (no button) for anything else that isn't live. Without an offer it
 * opens the site.
 */
export type LearnerLink =
  | { kind: "site" }
  | { kind: "live"; path: string }
  | { kind: "preview"; productId: string; slug: string | undefined }
  | null;

export function learnerLink(data: WizardData): LearnerLink {
  if (!data.offer) return { kind: "site" };
  // Drafts saved before `published` was recorded published every free offer.
  const published = data.refs.published ?? offerPublishable(data);
  if (published) return { kind: "live", path: offerSharePath(data) };
  if (data.offer === "course" && data.refs.productId) {
    return { kind: "preview", productId: data.refs.productId, slug: data.refs.productSlug };
  }
  return null;
}

/** Whether the offer was published with the school (see `learnerLink`). */
export function offerIsLive(data: WizardData): boolean {
  if (!data.offer) return false;
  return data.refs.published ?? offerPublishable(data);
}

/**
 * The "You're live" step's heading. A school whose CourseLit plan isn't in
 * place yet (an additional school waits in `pending_checkout`) is offline, so
 * it never says "is live" (see `schoolGoesLive`). Neither does one that is
 * still being switched on (`siteSwitchingOn`).
 */
export function liveStepCopy(
  data: WizardData,
  schoolName: string,
  online: boolean,
  switchingOn = false,
): { eyebrow: string; title: string; sub: string } {
  if (!online) {
    return {
      eyebrow: "Saved",
      title: `${schoolName} isn't live yet`,
      sub: "Everything you entered is saved. Your site stays offline until you pick a CourseLit plan.",
    };
  }
  if (switchingOn) {
    return {
      eyebrow: "Almost live",
      title: `${schoolName} is almost live`,
      sub: "We're switching your site on. It can take a few minutes, and this page tells you when it's ready.",
    };
  }
  return { eyebrow: "You're live", title: `${schoolName} is live`, sub: liveSubtitle(data) };
}

export function liveSubtitle(data: WizardData): string {
  const title = offerTitleOr(data);
  if (!data.offer) {
    return "Your site is up. Add your first course, community or download from the dashboard.";
  }
  if (courseWaitsForLesson(data)) {
    return `Your site is up. ${title} is saved as a draft. Add a live lesson to publish it.`;
  }
  if (downloadWaitsForFiles(data)) {
    return `Your site is up. ${title} is saved as a draft. Add its files to publish it.`;
  }
  if (!offerIsLive(data)) {
    return `Your site is up. ${title} appears once you connect payments and add a price.`;
  }
  const verb =
    data.offer === "course" ? "enroll in" : data.offer === "community" ? "join" : "get";
  return `Learners can visit your site and ${verb} ${offerTitleInSentence(data)} now.`;
}

export function laterItems(data: WizardData, online = true): string[] {
  const items: string[] = [];
  if (!online) items.push("Pick a CourseLit plan to put your site online");
  if (courseWaitsForLesson(data)) {
    items.push(`Add a live lesson to publish ${offerTitleInSentence(data)}`);
  } else if (downloadWaitsForFiles(data)) {
    items.push(`Add files to publish ${offerTitleInSentence(data)}`);
  } else if (data.offer && !offerIsLive(data)) {
    items.push(
      `Connect payments and add a price to publish ${offerTitleInSentence(data)}`,
    );
  }
  return items;
}

// ------------------------------------------------------------------ AI prompts

export function aiPromptFor(
  offer: OfferKind | null,
  schoolName: string,
  title: string,
  /** The offer was already created in the wizard: ask to build it out, not make another. */
  created = false,
): string {
  const school = schoolName.trim() || "your school";
  const named = title.trim();
  if (created && named && offer === "course") {
    return `In ${school}, add 5 sections with 3 lessons each to the course “${named}”, and draft the first lesson.`;
  }
  if (created && named && offer === "download") {
    return `In ${school}, write a description for the free download “${named}” that makes people want it.`;
  }
  switch (offer ?? "course") {
    case "community":
      return `Set up the ${school} community: write a short description, create spaces for introductions, questions and sharing work, and draft a welcome post.`;
    case "download":
      return `Create a free download in ${school} called “${title.trim() || "[your guide]"}”, write a description that makes people want it, and set it up as a lead magnet.`;
    default:
      return `Create a course in ${school} called “${title.trim() || "[your topic]"}” for beginners, with 5 sections and 3 lessons each, and draft the first lesson.`;
  }
}

export type AiApp = {
  key: "claude" | "chatgpt" | "cursor" | "other";
  name: string;
  mono: string;
  steps: string[];
};

export const AI_APPS: AiApp[] = [
  {
    key: "claude",
    name: "Claude",
    mono: "Cl",
    steps: [
      "In Claude, open Settings, then Connectors, and add a custom connector.",
      "Paste the CourseLit address below and save.",
      "Sign in with CourseLit when asked.",
    ],
  },
  {
    key: "chatgpt",
    name: "ChatGPT",
    mono: "Ch",
    steps: [
      "In ChatGPT, open Settings, then Connectors, and add a new connector.",
      "Paste the CourseLit address below.",
      "Sign in with CourseLit when asked.",
    ],
  },
  {
    key: "cursor",
    name: "Cursor",
    mono: "Cu",
    steps: [
      "In Cursor, open Settings, then MCP, and add a new server.",
      "Paste the CourseLit address below as the server URL.",
      "Sign in with CourseLit when the browser opens.",
    ],
  },
  {
    key: "other",
    name: "Other",
    mono: "+",
    steps: [
      "In your app, add a remote MCP server.",
      "Paste the CourseLit address below.",
      "Sign in with CourseLit when asked, or use an API key if your app needs one.",
    ],
  },
];

export type AiStatus = "idle" | "waiting" | "connected" | "detected" | "failed";

/** How long to wait for the assistant before offering help. */
export const AI_TIMEOUT_MS = 5 * 60 * 1000;

export function aiStatusAfterPoll(input: {
  current: AiStatus;
  newConnection: boolean;
  newProduct: boolean;
  waitingSince: number | null;
  now: number;
}): AiStatus {
  if (input.current === "detected") return "detected";
  if (input.newProduct) return "detected";
  if (input.newConnection) return "connected";
  if (
    input.current === "waiting" &&
    input.waitingSince !== null &&
    input.now - input.waitingSince >= AI_TIMEOUT_MS
  ) {
    return "failed";
  }
  return input.current;
}

/** Connections that appeared, or were used, since the panel opened. */
export function hasNewConnection(
  baseline: Array<{ id: string; lastUsedAt: string | null }>,
  current: Array<{ id: string; lastUsedAt: string | null; connectedAt?: string }>,
  openedAt: number,
): boolean {
  const known = new Map(baseline.map((item) => [item.id, item.lastUsedAt]));
  return current.some((item) => {
    if (!known.has(item.id)) return true;
    const before = known.get(item.id) ?? null;
    if (item.lastUsedAt && item.lastUsedAt !== before) {
      return new Date(item.lastUsedAt).getTime() >= openedAt - 1000;
    }
    return false;
  });
}

// ----------------------------------------------------------------------- draft

/** Transient upload state is never stored: only finished uploads survive a reload. */
function persistFile(file: UploadedFile | null): UploadedFile | null {
  if (file?.status !== "done") return null;
  return { ...file, pct: 100 };
}

export function serializeDraft(data: WizardData): Record<string, unknown> {
  return {
    v: 1,
    profile: data.profile,
    school: data.school,
    subdomain: data.subdomain,
    currency: data.currency,
    locale: data.locale,
    offer: data.offer,
    price: data.price,
    amount: data.amount,
    course: {
      ...data.course,
      cover: persistFile(data.course.cover),
      video: persistFile(data.course.video),
    },
    community: data.community,
    download: {
      ...data.download,
      files: data.download.files.map(persistFile).filter(Boolean),
    },
    brand: { ...data.brand, logo: persistFile(data.brand.logo) },
    plan: data.plan,
    refs: data.refs,
  };
}

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function parseFile(value: unknown): UploadedFile | null {
  const raw = obj(value);
  if (typeof raw.id !== "string" || typeof raw.mediaId !== "string") return null;
  return {
    id: raw.id,
    name: str(raw.name),
    size: typeof raw.size === "number" ? raw.size : 0,
    mediaId: raw.mediaId,
    url: typeof raw.url === "string" ? raw.url : null,
    thumbnailUrl: typeof raw.thumbnailUrl === "string" ? raw.thumbnailUrl : null,
    mimeType: str(raw.mimeType, "application/octet-stream"),
    status: "done",
    pct: 100,
  };
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/** Rebuild wizard data from a stored draft, tolerating missing or malformed parts. */
export function parseDraft(
  draft: unknown,
  defaults?: Parameters<typeof emptyWizardData>[0],
): WizardData {
  const base = emptyWizardData(defaults);
  const raw = obj(draft);
  if (Object.keys(raw).length === 0) return base;
  const course = obj(raw.course);
  const community = obj(raw.community);
  const download = obj(raw.download);
  const brand = obj(raw.brand);
  const plan = obj(raw.plan);
  const refs = obj(raw.refs);
  const subdomain = str(raw.subdomain);

  const offer = ["course", "community", "download"].includes(raw.offer as string)
    ? (raw.offer as OfferKind)
    : null;
  const price = oneOf<PriceMode>(raw.price, ["free", "paid"], "free");
  return {
    profile: parseCreatorProfile(raw.profile),
    school: str(raw.school),
    subdomain,
    subdomainTouched: Boolean(subdomain),
    currency: str(raw.currency, base.currency),
    locale: resolveLearnerLocale(str(raw.locale, base.locale)),
    offer,
    price,
    amount: str(raw.amount),
    course: {
      title: str(course.title),
      description: str(course.description),
      cover: parseFile(course.cover),
      lessonTitle: str(course.lessonTitle),
      lessonKind: oneOf<LessonKind>(course.lessonKind, ["text", "video"], "text"),
      lessonBody: str(course.lessonBody),
      video: parseFile(course.video),
    },
    community: {
      name: str(community.name),
      description: str(community.description),
      join: oneOf<JoinMode>(community.join, ["any", "request"], "any"),
      question: str(community.question, DEFAULT_COMMUNITY_QUESTION),
      welcome: str(community.welcome),
    },
    download: {
      title: str(download.title),
      description: str(download.description),
      files: (Array.isArray(download.files) ? download.files : [])
        .map(parseFile)
        .filter((file): file is UploadedFile => file !== null),
      // Drafts from before the choice existed saved every free download as one.
      leadMagnet:
        typeof download.leadMagnet === "boolean"
          ? download.leadMagnet
          : offer === "download" && price === "free",
    },
    brand: {
      themeId: str(brand.themeId, DEFAULT_THEME_ID) || DEFAULT_THEME_ID,
      tagline: str(brand.tagline).slice(0, TAGLINE_MAX),
      logo: parseFile(brand.logo),
    },
    plan: {
      plan: oneOf<PlanId>(plan.plan, ["pro", "business"], "pro"),
      interval: oneOf<BillingInterval>(plan.interval, ["month", "year"], "month"),
    },
    refs: {
      productId: typeof refs.productId === "string" ? refs.productId : undefined,
      productSlug: typeof refs.productSlug === "string" ? refs.productSlug : undefined,
      communityId: typeof refs.communityId === "string" ? refs.communityId : undefined,
      sectionId: typeof refs.sectionId === "string" ? refs.sectionId : undefined,
      lessonId: typeof refs.lessonId === "string" ? refs.lessonId : undefined,
      lessonType:
        refs.lessonType === "video" || refs.lessonType === "text"
          ? refs.lessonType
          : undefined,
      fileLessons: Object.fromEntries(
        Object.entries(obj(refs.fileLessons)).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
      planId: typeof refs.planId === "string" ? refs.planId : undefined,
      planKind:
        refs.planKind === "free" || refs.planKind === "paid" ? refs.planKind : undefined,
      planAmountMinor:
        typeof refs.planAmountMinor === "number" ? refs.planAmountMinor : undefined,
      planCurrency: typeof refs.planCurrency === "string" ? refs.planCurrency : undefined,
      published: typeof refs.published === "boolean" ? refs.published : undefined,
    },
  };
}

// ---------------------------------------------------------------------- resume

export function resumeRows(
  step: WizardStep,
  env: Pick<FlowEnv, "firstRun" | "hosted">,
  data: WizardData,
  accountName: string,
  trialEndsAt: string | null = null,
): Array<{ key: string; name: string; desc: string; done: boolean; next: boolean }> {
  const groups = stepperGroups(env).filter((group) => group.key !== "live");
  const current = stepperIndex(stepperGroups(env), step);
  const fullUrl = `${data.subdomain || "your-school"}`;
  const descriptions: Record<StepperGroup["key"], string> = {
    you: accountName,
    school: fullUrl,
    offer: offerTitle(data) || "Not chosen yet",
    site: "Logo, colour and tagline",
    plan: trialEndsAt
      ? `Free trial until ${new Date(trialEndsAt).toLocaleDateString(undefined, { month: "long", day: "numeric" })}`
      : "Choose a CourseLit plan to go live",
    live: "",
  };
  return groups.map((group, index) => ({
    key: group.key,
    name: group.label,
    desc: descriptions[group.key],
    done: index < current,
    next: index === current,
  }));
}

// ------------------------------------------------------------------ site domain

/**
 * The domain school addresses live under. Learned from a school the user
 * already has; otherwise guessed from the admin's own hostname.
 */
export function deriveSiteDomain(
  schools: Array<{ subdomain?: string; storefrontHost?: string | null }>,
  adminHostname: string,
): string {
  for (const school of schools) {
    const host = school.storefrontHost?.toLowerCase();
    const sub = school.subdomain?.toLowerCase();
    if (host && sub && host.startsWith(`${sub}.`)) return host.slice(sub.length + 1);
  }
  const labels = adminHostname.toLowerCase().split(".").filter(Boolean);
  if (labels.length >= 3) return labels.slice(1).join(".");
  return labels.join(".") || "courselit.app";
}
