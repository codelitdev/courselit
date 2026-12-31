"use client";

import { ArrowRight, ChevronLeft, CircleAlert, Eye } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useAdminShellContext } from "@/components/layout/admin-shell-context";
import { CourseLitLogo } from "@/components/layout/courselit-logo";
import { CourseLitLoading } from "@/components/loading";
import { fetchMarketingPreference, saveMarketingPreference } from "@/lib/marketing-preference";
import { rateLimitErrorMessage } from "@/lib/rate-limit";
import { Button } from "@/components/ui/codelit/button";
import { OnboardingResumeDialog } from "@/components/ui/codelit/onboarding-resume-dialog";
import {
  OnboardingFooter,
  OnboardingPreview,
  OnboardingShell,
} from "@/components/ui/codelit/onboarding-shell";
import {
  type RowState,
  Spinner,
  StatusBadge,
} from "@/components/ui/codelit/onboarding-ui";
import {
  AiForm,
  AiStatusPane,
  aiBadge,
  appDisplayName,
  type DetectedOffer,
  useAiConnection,
} from "./ai-panel";
import {
  ApiError,
  adoptProduct,
  applyBranding,
  assertAcceptedFile,
  type BillingCatalog,
  checkSubdomain,
  createPreviewGrant,
  createSchool,
  fetchBillingCatalog,
  fetchPaymentsConnected,
  getOnboarding,
  getSchoolStatus,
  newUploadingFile,
  patchOnboarding,
  publishOffer,
  saveOffer,
  selectSchool,
  startBillingCheckout,
  UPLOAD_TARGETS,
  updateAccountName,
  uploadWizardFile,
} from "./api";
import {
  buildFlow,
  deriveSiteDomain,
  detectLocaleDefaults,
  emptyWizardData,
  type FieldErrors,
  hasUploadsInFlight,
  courseWaitsForLesson,
  downloadWaitsForFiles,
  isHiddenPaidOffer,
  isPaidOffer,
  isValidSubdomain,
  learnerLink,
  nameToSaveOnLeave,
  nextStep,
  type OfferChoice,
  offerChoiceOf,
  offerSavedToast,
  offerTitleOr,
  parseDraft,
  pickOfferPatch,
  previousStep,
  resolveResumeStep,
  resumeRows,
  type SubdomainStatus,
  sanitizeSubdomainInput,
  serializeDraft,
  showsPlanStep,
  stepperGroupDone,
  stepperGroups,
  stepperIndex,
  subdomainFromName,
  suggestOffer,
  toServerStep,
  type UploadedFile,
  validateBuild,
  validateStep,
  type WizardData,
  type WizardStep,
  taglineError,
} from "./flow";
import {
  HomePreview,
  ProductPreview,
  UsesPreview,
  WirePreview,
} from "./previews";
import {
  checkoutReturnQuery,
  markManagedCheckout,
  markResumePrompted,
  shouldOfferResume,
  takeManagedCheckout,
} from "./session";
import { coursePreviewPath } from "@/lib/product-publishing";
import {
  afterBrandStep,
  BILLING_PAGE_HREF,
  catalogTrialDays,
  CHOOSE_PLAN_HREF,
  isHostedDeployment,
  type PlanPickerMode,
  planPickerCopy,
  planPricesAvailable,
  planStepSettled,
  resolveSetupEntry,
  schoolAlreadyLive,
  schoolGoesLive,
  siteSwitchingOn,
} from "@/lib/plan-picker";
import { storefrontUrl } from "@/lib/storefront-url";
import { setObservedSchool } from "@/components/browser-observability";
import {
  AboutStep,
  BrandStep,
  BuildStep,
  LiveStep,
  OfferStep,
  PlanStep,
  SchoolStep,
  SetupStep,
  type StepCtx,
  type UploadSlot,
} from "./steps";

export type WizardProps = {
  /** `?new=1`: start another school for a user who already has one. */
  isNew: boolean;
  /** `?checkout=return`: back from the CourseLit plan checkout. */
  checkoutReturn: boolean;
  /** `?resume=1`: offer the Resume dialog. */
  resume: boolean;
  /** `?plan=1`: open on the plan step, e.g. to buy a plan during a trial. */
  choosePlan?: boolean;
};

type SchoolInfo = {
  id: string;
  name: string;
  status?: string;
  subdomain: string;
  host: string | null;
  origin: string | null;
};

type LiveKey = "site" | "community" | "offer";
type SaveState = "saved" | "saving";

function uid(): string {
  return `f_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}

/** A rate-limited school creation says why and how long to wait (#1017). */
function createSchoolErrorText(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.reason === "school_limit_reached") {
    return "This installation already has its school, or your account can't create one. Ask a school owner to invite you to their team.";
  }
  return (error instanceof ApiError && rateLimitErrorMessage(error)) || fallback;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Sign-in names new accounts after the email prefix; that is not a real name. */
function realAccountName(
  account: { name?: string | null; email?: string | null } | null,
) {
  const name = account?.name?.trim() ?? "";
  const prefix = account?.email?.split("@", 1)[0]?.trim().toLowerCase();
  return name && name.toLowerCase() !== prefix ? name : "";
}

export function SetupWizard({
  isNew,
  checkoutReturn,
  resume,
  choosePlan,
}: WizardProps) {
  const router = useRouter();
  const shell = useAdminShellContext();
  const account = shell?.account ?? null;
  const knownSchools = shell?.schools ?? [];

  const localeDefaults = useMemo(
    () =>
      detectLocaleDefaults(
        typeof navigator === "undefined" ? undefined : navigator.language,
      ),
    [],
  );
  const siteDomain = useMemo(
    () =>
      deriveSiteDomain(
        knownSchools,
        typeof window === "undefined" ? "courselit.app" : window.location.hostname,
      ),
    [knownSchools],
  );

  // ----------------------------------------------------------------- state
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<BillingCatalog | null>(null);
  const [hosted, setHosted] = useState(true);
  const [trialEndsAt, setTrialEndsAt] = useState<string | null>(null);
  /**
   * Whether the school is online for learners: false while it waits for a
   * CourseLit plan (an additional school starts in `pending_checkout`), so
   * the wizard never says it is live.
   */
  const [siteOnline, setSiteOnline] = useState(true);
  const [firstRun, setFirstRun] = useState(false);
  const planVisited = useRef(false);
  const [step, setStep] = useState<WizardStep>("about");
  const [data, setData] = useState<WizardData>(() => emptyWizardData(localeDefaults));
  const [accountName, setAccountName] = useState(realAccountName(account));
  /** The product news box; null when it isn't asked (off, or answered before). */
  const [news, setNews] = useState<boolean | null>(null);
  const savedNews = useRef<boolean | null>(null);
  const [school, setSchool] = useState<SchoolInfo | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [availability, setAvailability] = useState<SubdomainStatus>("idle");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [createRows, setCreateRows] = useState<Record<string, RowState>>({});
  const [createError, setCreateError] = useState<string | null>(null);
  /** Setup finished; waiting for the creator to press Continue. */
  const [createReady, setCreateReady] = useState(false);
  const [liveReady, setLiveReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [failed, setFailed] = useState<{ retry: () => void } | null>(null);
  const [planMode, setPlanMode] = useState<"form" | "checkout">("form");
  /** "manage": the plan picker of a school that is already live (#1007). */
  const [pickerMode, setPickerMode] = useState<PlanPickerMode>("onboarding");
  /** A live school's plan picker never saves setup progress. */
  const manageRef = useRef(false);
  const [cancelled, setCancelled] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [goingLive, setGoingLive] = useState(false);
  const [liveRows, setLiveRows] = useState<Record<LiveKey, RowState>>({
    site: "wait",
    community: "wait",
    offer: "wait",
  });
  const [liveFailed, setLiveFailed] = useState<LiveKey | null>(null);
  const [paidConfirmed, setPaidConfirmed] = useState(false);
  const [prevOpen, setPrevOpen] = useState(false);
  const [showResume, setShowResume] = useState(false);
  const [resumeStep, setResumeStep] = useState<WizardStep>("offer");
  /** Whether the school can take payments; `null` until checked. */
  const [paymentsConnected, setPaymentsConnected] = useState<boolean | null>(null);
  const [openingPreview, setOpeningPreview] = useState(false);

  const dataRef = useRef(data);
  dataRef.current = data;
  const stepRef = useRef(step);
  stepRef.current = step;
  const schoolRef = useRef(school);
  schoolRef.current = school;
  const formRef = useRef<HTMLDivElement>(null);
  const cancelledUploads = useRef(new Set<string>());
  const hydrated = useRef(false);

  const [aiPanel, setAiPanel] = useState(false);
  const aiOpen = aiPanel && (step === "build" || step === "live");
  const ai = useAiConnection({
    active: aiOpen,
    schoolId: school?.id ?? null,
    ownProductId: data.refs.productId,
  });
  const [aiEverConnected, setAiEverConnected] = useState(false);
  useEffect(() => {
    if (ai.status === "connected" || ai.status === "detected") setAiEverConnected(true);
  }, [ai.status]);

  const patch = useCallback((next: Partial<WizardData>) => {
    setData((current) => ({ ...current, ...next }));
    setErrors({});
  }, []);

  const offerSuggestion = useMemo(() => suggestOffer(data.profile), [data.profile]);

  const flow = useMemo(
    () => buildFlow({ firstRun, hosted, hasOffer: data.offer !== null }),
    [firstRun, hosted, data.offer],
  );
  if (step === "plan") planVisited.current = true;
  const groups = useMemo(
    () =>
      pickerMode === "manage"
        ? [{ key: "plan" as const, label: "Plan", steps: ["plan" as WizardStep] }]
        : stepperGroups({
            firstRun,
            hosted: showsPlanStep({
              hosted,
              firstRun,
              schoolKnown: school !== null,
              siteOnline,
              step,
              planVisited: planVisited.current,
            }),
          }),
    [firstRun, hosted, pickerMode, school, siteOnline, step],
  );

  // ------------------------------------------------------------- persistence
  const persist = useCallback(
    async (
      stepToStore?: WizardStep,
      extra?: { status?: "in_progress" | "complete" },
    ) => {
      const current = schoolRef.current;
      if (!current || manageRef.current) return;
      setSaveState("saving");
      try {
        await patchOnboarding(current.id, {
          step: toServerStep(stepToStore ?? stepRef.current),
          draft: serializeDraft(dataRef.current),
          ...(extra ?? {}),
        });
        setSaveState("saved");
        setFailed(null);
      } catch (error) {
        setSaveState("saved");
        setFailed({ retry: () => void persist(stepToStore, extra) });
        throw error;
      }
    },
    [],
  );

  // Autosave the draft shortly after it changes.
  useEffect(() => {
    if (
      booting ||
      !schoolRef.current ||
      !hydrated.current ||
      creating ||
      goingLive ||
      manageRef.current
    )
      return;
    setSaveState("saving");
    const timer = setTimeout(() => {
      void persist().catch(() => undefined);
    }, 1200);
    return () => clearTimeout(timer);
  }, [data, booting, creating, goingLive, persist]);

  const goTo = useCallback(
    (next: WizardStep) => {
      setErrors({});
      setFailed(null);
      setPrevOpen(false);
      setStep(next);
      stepRef.current = next;
      formRef.current?.scrollTo({ top: 0 });
      void persist(next).catch(() => undefined);
    },
    [persist],
  );

  // Keep the buyer's email and payment ids out of the address and the history.
  useEffect(() => {
    const query = checkoutReturnQuery(window.location.search);
    if (query) window.history.replaceState(null, "", `/onboarding/setup${query}`);
  }, []);

  useEffect(() => {
    if (!firstRun) return;
    let active = true;
    void fetchMarketingPreference().then((preference) => {
      if (active && preference?.available && !preference.answered) setNews(false);
    });
    return () => {
      active = false;
    };
  }, [firstRun]);

  /** Never holds up the wizard: unsaved, the Overview page asks again. */
  function saveNews() {
    if (news === null || news === savedNews.current) return;
    saveMarketingPreference(news).then(
      () => {
        savedNews.current = news;
      },
      () => {},
    );
  }

  // -------------------------------------------------------------- bootstrap
  useEffect(() => {
    let active = true;
    void (async () => {
      let isHosted = true;
      try {
        const loaded = await fetchBillingCatalog();
        if (!active) return;
        setCatalog(loaded);
        isHosted = isHostedDeployment(loaded);
      } catch {
        isHosted = true;
      }
      setHosted(isHosted);

      const existing =
        knownSchools.find((item) => item.selected) ?? knownSchools[0] ?? null;
      const fresh = isNew || !existing;
      if (fresh) {
        setFirstRun(!existing);
        setStep(existing ? "school" : "about");
        setBooting(false);
        hydrated.current = true;
        return;
      }

      // Continue a school that already exists.
      if (existing.isOwner === false) {
        router.replace("/");
        return;
      }
      try {
        const onboarding = await getOnboarding(existing.id);
        if (!active) return;
        // An unverified plan catalog looks self-hosted; the school knows better.
        isHosted = isHostedDeployment(null, onboarding.billing.required);
        setHosted(isHosted);
        const entry = resolveSetupEntry({
          isOwner: true,
          billingRequired: onboarding.billing.required,
          alreadyLive: schoolAlreadyLive({
            onboardingStatus: onboarding.status,
            onboardingStep: onboarding.step,
            schoolStatus: existing.status,
          }),
          onboardingStatus: onboarding.status,
          planSettled: planStepSettled({
            onboardingStep: onboarding.step,
            billing: onboarding.billing,
            schoolStatus: existing.status,
          }),
          managedCheckout: checkoutReturn && takeManagedCheckout(existing.id),
          choosePlan: Boolean(choosePlan),
          checkoutReturn,
        });
        if (entry.kind === "dashboard") {
          router.replace("/");
          return;
        }
        if (entry.kind === "billing") {
          router.replace(BILLING_PAGE_HREF);
          return;
        }
        const info: SchoolInfo = {
          id: existing.id,
          name: existing.name,
          status: existing.status,
          subdomain: existing.subdomain ?? "",
          host: existing.storefrontHost ?? null,
          origin: existing.storefrontOrigin ?? null,
        };
        const restored = parseDraft(onboarding.draft, localeDefaults);
        // Prices are in the school's currency, whatever the draft remembers.
        if (existing.currency) restored.currency = existing.currency;
        restored.school = info.name;
        restored.subdomain = info.subdomain || restored.subdomain;
        restored.subdomainTouched = true;
        setSchool(info);
        schoolRef.current = info;
        setData(restored);
        dataRef.current = restored;
        setFirstRun(false);
        // Back from checkout: only a paid plan confirms the payment. A running
        // trial is entitled too, but it says nothing about this checkout.
        const paid = onboarding.billing.paid || !onboarding.billing.required;
        setTrialEndsAt(onboarding.billing.trialEndsAt);
        setSiteOnline(
          schoolGoesLive({ billing: onboarding.billing, schoolStatus: existing.status }),
        );
        const target = resolveResumeStep(onboarding.step, {
          hosted: isHosted,
          hasOffer: restored.offer !== null,
        });
        if (entry.kind === "plan" && entry.mode === "manage") {
          manageRef.current = true;
          setPickerMode("manage");
          setPlanMode("form");
          setStep("plan");
          stepRef.current = "plan";
        } else if (entry.kind === "checkout-return") {
          if (paid) {
            setStep("plan");
            setPaidConfirmed(true);
            setGoingLive(true);
            setBooting(false);
            hydrated.current = true;
            return;
          }
          setCancelled(true);
          setStep("plan");
        } else if (entry.kind === "plan") {
          setPlanMode("form");
          setStep("plan");
        } else {
          setStep(target);
          setResumeStep(target);
          if (resume && shouldOfferResume(onboarding, existing.status))
            setShowResume(true);
        }
        setBooting(false);
        hydrated.current = true;
      } catch (error) {
        if (!active) return;
        setBootError(errorText(error, "We couldn't load your setup. Please refresh."));
        setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
    // Bootstrap runs once per visit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const real = realAccountName(account);
    if (real && !accountName) setAccountName(real);
  }, [account, accountName]);

  // ---------------------------------------------------- subdomain availability
  useEffect(() => {
    if (step !== "school" || creating || school) return;
    const value = data.subdomain;
    if (!value) {
      setAvailability("idle");
      return;
    }
    if (!isValidSubdomain(value)) {
      setAvailability("invalid");
      return;
    }
    setAvailability("checking");
    let active = true;
    const timer = setTimeout(() => {
      checkSubdomain(value)
        .then((result) => {
          if (!active) return;
          setSuggestions(result.suggestions ?? []);
          setAvailability(
            result.available ? "ok" : result.reason === "invalid" ? "invalid" : "taken",
          );
        })
        .catch(() => {
          if (!active) return;
          setAvailability("idle");
        });
    }, 450);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [data.subdomain, step, creating, school]);

  // --------------------------------------------------------- site switched on
  // After the checkout a background job switches the site on. Look until it
  // has, so "is live" is only said once visitors can open it.
  const switchingOn = siteSwitchingOn({ online: siteOnline, schoolStatus: school?.status });
  const waitingSchoolId =
    switchingOn && (step === "live" || goingLive) ? (school?.id ?? null) : null;
  useEffect(() => {
    if (!waitingSchoolId) return;
    let active = true;
    const look = () =>
      void getSchoolStatus(waitingSchoolId)
        .then((status) => {
          if (!active || !status) return;
          setSchool((current) =>
            current && current.status !== status ? { ...current, status } : current,
          );
        })
        .catch(() => undefined);
    look();
    const timer = setInterval(look, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [waitingSchoolId]);

  // ------------------------------------------------------- payments connected
  const recheckPayments = useCallback(async (): Promise<boolean | null> => {
    const current = schoolRef.current;
    if (!current) return null;
    try {
      const connected = await fetchPaymentsConnected(current.id);
      setPaymentsConnected(connected);
      return connected;
    } catch {
      setPaymentsConnected((value) => value ?? false);
      return null;
    }
  }, []);

  // The price is asked for on the offer form once payments are connected. The
  // creator may connect them in another tab, so look again when they return.
  const pricingVisible = step === "build" && data.price === "paid";
  useEffect(() => {
    if (!pricingVisible || !school) return;
    void recheckPayments();
    const onFocus = () => void recheckPayments();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [pricingVisible, school, recheckPayments]);

  // ----------------------------------------------------------------- derived
  // The previews fill in "Your school" in the site's own language.
  const previewSchoolName = school?.name ?? data.school.trim();
  const schoolName = previewSchoolName || "Your school";
  const host = school?.host ?? `${data.subdomain || "your-school"}.${siteDomain}`;
  const siteUrl =
    school?.origin ??
    `https://${school?.host ?? `${data.subdomain || "your-school"}.${siteDomain}`}`;
  const uploadsBusy = hasUploadsInFlight(data);
  /** Uploads are refused until the school has a plan, which comes later (#1393). */
  const uploadsNeedPlan = !siteOnline;
  const isLast = step === "live";
  const inCreating = step === "school" && creating;
  const inCheckout = step === "plan" && planMode === "checkout";
  const inGoingLive = goingLive;
  // Once going live finishes, the step bar is on Live, matching "… is live".
  const stepIndex = stepperIndex(groups, inGoingLive && liveReady ? "live" : step);

  // -------------------------------------------------------------- uploads
  const setFile = useCallback(
    (slot: UploadSlot, id: string, fn: (file: UploadedFile) => UploadedFile) => {
      setData((current) => {
        const apply = (file: UploadedFile | null) =>
          file && file.id === id ? fn(file) : file;
        if (slot === "cover")
          return {
            ...current,
            course: { ...current.course, cover: apply(current.course.cover) },
          };
        if (slot === "video")
          return {
            ...current,
            course: { ...current.course, video: apply(current.course.video) },
          };
        if (slot === "logo")
          return {
            ...current,
            brand: { ...current.brand, logo: apply(current.brand.logo) },
          };
        return {
          ...current,
          download: {
            ...current.download,
            files: current.download.files.map((file) =>
              file.id === id ? fn(file) : file,
            ),
          },
        };
      });
    },
    [],
  );

  /** Cover and logo come from the shared image dialog, already uploaded. */
  function selectImage(slot: "cover" | "logo", file: UploadedFile) {
    setData((state) =>
      slot === "cover"
        ? { ...state, course: { ...state.course, cover: file } }
        : { ...state, brand: { ...state.brand, logo: file } },
    );
  }

  function startUpload(slot: UploadSlot, files: File[]) {
    const current = schoolRef.current;
    if (!current) return;
    for (const file of files) {
      const id = uid();
      const placeholder = newUploadingFile(id, file);
      setData((state) => {
        if (slot === "cover")
          return { ...state, course: { ...state.course, cover: placeholder } };
        if (slot === "video")
          return { ...state, course: { ...state.course, video: placeholder } };
        if (slot === "logo")
          return { ...state, brand: { ...state.brand, logo: placeholder } };
        return {
          ...state,
          download: {
            ...state.download,
            files: [...state.download.files, placeholder],
          },
        };
      });
      setErrors({});
      Promise.resolve()
        .then(() => assertAcceptedFile(slot, file))
        .then(() =>
          uploadWizardFile(current.id, UPLOAD_TARGETS[slot], file, id, (pct) => {
            if (!cancelledUploads.current.has(id))
              setFile(slot, id, (item) => ({ ...item, pct }));
          }),
        )
        .then((done) => {
          if (cancelledUploads.current.has(id)) return;
          setFile(slot, id, () => done);
        })
        .catch((error: unknown) => {
          if (cancelledUploads.current.has(id)) return;
          setFile(slot, id, (item) => ({
            ...item,
            status: "error",
            error: errorText(error, "That upload didn't finish. Try again."),
          }));
        });
    }
  }

  function removeUpload(slot: UploadSlot, id?: string) {
    setData((state) => {
      const target =
        slot === "cover"
          ? state.course.cover
          : slot === "video"
            ? state.course.video
            : slot === "logo"
              ? state.brand.logo
              : state.download.files.find((file) => file.id === id);
      if (target?.status === "uploading") cancelledUploads.current.add(target.id);
      if (slot === "cover")
        return { ...state, course: { ...state.course, cover: null } };
      if (slot === "video")
        return { ...state, course: { ...state.course, video: null } };
      if (slot === "logo") return { ...state, brand: { ...state.brand, logo: null } };
      return {
        ...state,
        download: {
          ...state.download,
          files: state.download.files.filter((file) => file.id !== id),
        },
      };
    });
  }

  // ------------------------------------------------------------ school step
  function setSchoolName(value: string) {
    const current = dataRef.current;
    const next: Partial<WizardData> = { school: value };
    if (!current.subdomainTouched) next.subdomain = subdomainFromName(value);
    patch(next);
  }

  function setSubdomain(value: string) {
    patch({ subdomain: sanitizeSubdomainInput(value), subdomainTouched: true });
  }

  const createFlow = useCallback(async () => {
    const current = dataRef.current;
    setCreating(true);
    setCreateError(null);
    setCreateReady(false);
    const rows = (site: RowState, community: RowState, open: RowState) =>
      setCreateRows({ site, community, open });
    let created = schoolRef.current;
    // The real work takes a fraction of a second. Each row stays on screen for
    // at least a beat, so the creator can read what is being set up.
    const STEP_MS = 1000;
    const wait = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms));
    let stopped = false;
    try {
      if (!created) {
        rows("run", "wait", "wait");
        const pacing = (async () => {
          await wait(STEP_MS);
          if (stopped) return;
          rows("done", "run", "wait");
          await wait(STEP_MS);
        })();
        const result = await createSchool({
          name: current.school.trim(),
          subdomain: current.subdomain,
          locale: current.locale,
          currency: current.currency,
        });
        created = {
          id: result.id,
          name: result.name,
          status: result.status,
          subdomain: result.subdomain,
          host: result.storefrontHost ?? null,
          origin: result.storefrontOrigin ?? null,
        };
        schoolRef.current = created;
        setSchool(created);
        await pacing;
      }
      rows("done", "done", "run");
      await Promise.all([selectSchool(created.id), wait(STEP_MS)]);
      setObservedSchool(created.id);
      rows("done", "done", "done");
      // The plan catalog can look self-hosted; the new school's billing
      // settles whether it needs a plan (an additional school has no trial).
      const onboarding = await getOnboarding(created.id).catch(() => null);
      if (onboarding) {
        setHosted(isHostedDeployment(null, onboarding.billing.required));
        setTrialEndsAt(onboarding.billing.trialEndsAt);
      }
      setSiteOnline(
        schoolGoesLive({
          billing: onboarding?.billing ?? null,
          schoolStatus: created.status,
        }),
      );
      // From here on the URL describes the school, not a new one.
      window.history.replaceState(null, "", "/onboarding/setup");
      stepRef.current = "offer";
      await patchOnboarding(created.id, {
        step: "offer",
        draft: serializeDraft({ ...dataRef.current, subdomainTouched: true }),
      }).catch(() => undefined);
      hydrated.current = true;
      // The creator reads the finished list, then presses Continue.
      setCreateReady(true);
    } catch (error) {
      stopped = true;
      if (error instanceof ApiError && error.reason === "subdomain_taken") {
        setCreating(false);
        setAvailability("taken");
        setErrors({ subdomain: "That address is taken. Pick another." });
        return;
      }
      if (!created) {
        rows("fail", "wait", "wait");
      } else {
        rows("done", "done", "fail");
      }
      setCreateError(
        createSchoolErrorText(
          error,
          errorText(error, "We couldn't create your school. Please try again."),
        ),
      );
    }
  }, []);

  // -------------------------------------------------------------- going live
  const liveKeys = useMemo<LiveKey[]>(() => {
    const keys: LiveKey[] = ["site", "community"];
    if (data.offer && data.offer !== "community") keys.push("offer");
    return keys;
  }, [data.offer]);

  const runGoingLive = useCallback(
    async (from?: LiveKey) => {
      const current = schoolRef.current;
      if (!current) return;
      const keys = liveKeys;
      const start = from ? Math.max(0, keys.indexOf(from)) : 0;
      setGoingLive(true);
      setLiveReady(false);
      setLiveFailed(null);
      setErrors({});
      if (!from) {
        setLiveRows({ site: "wait", community: "wait", offer: "wait" });
      }
      for (const key of keys.slice(start)) {
        setLiveRows((rows) => ({ ...rows, [key]: "run" }));
        try {
          const state = dataRef.current;
          if (key === "site") {
            await applyBranding(current.id, state, current.name);
          } else if (
            (key === "community" && state.offer === "community") ||
            key === "offer"
          ) {
            const published = await publishOffer(current.id, state);
            setData((value) => ({ ...value, refs: { ...value.refs, published } }));
            dataRef.current = {
              ...dataRef.current,
              refs: { ...dataRef.current.refs, published },
            };
          }
          setLiveRows((rows) => ({ ...rows, [key]: "done" }));
        } catch {
          setLiveRows((rows) => ({ ...rows, [key]: "fail" }));
          setLiveFailed(key);
          return;
        }
      }
      await persist("live").catch(() => undefined);
      setLiveReady(true);
    },
    [liveKeys, persist],
  );

  const autoLiveStarted = useRef(false);
  useEffect(() => {
    if (!booting && goingLive && !autoLiveStarted.current && school) {
      autoLiveStarted.current = true;
      void runGoingLive();
    }
  }, [booting, goingLive, school, runGoingLive]);

  async function enterPlanOrLive() {
    // A school that is covered by a plan (or needs none) goes straight live;
    // one waiting for a plan picks one, or ends saying it isn't live yet.
    const current = schoolRef.current;
    if (!current) return;
    const onboarding = await getOnboarding(current.id).catch(() => null);
    if (onboarding) setHosted(isHostedDeployment(null, onboarding.billing.required));
    const next = afterBrandStep({
      billing: onboarding?.billing ?? null,
      hosted,
      checkoutAvailable: planPricesAvailable(catalog),
    });
    if (next.kind === "plan") {
      setPlanMode("form");
      goTo("plan");
      return;
    }
    setSiteOnline(
      next.kind === "live" &&
        schoolGoesLive({
          billing: onboarding?.billing ?? null,
          schoolStatus: current.status,
        }),
    );
    setPaidConfirmed(false);
    await runGoingLive();
  }

  async function openCheckout() {
    const current = schoolRef.current;
    if (!current) return;
    const selected = catalog?.offers.find(
      (offer) => offer.plan === data.plan.plan && offer.interval === data.plan.interval,
    );
    if (!catalog?.catalogRevision || !selected) {
      setCheckoutError("Paid checkout is temporarily unavailable. Please try again.");
      return;
    }
    setSaving(true);
    setCheckoutError(null);
    setPlanMode("checkout");
    try {
      await persist("plan").catch(() => undefined);
      if (manageRef.current) markManagedCheckout(current.id);
      const { checkoutUrl } = await startBillingCheckout(current.id, {
        plan: data.plan.plan,
        interval: data.plan.interval,
        catalogRevision: catalog.catalogRevision,
      });
      window.location.assign(checkoutUrl);
    } catch (error) {
      setSaving(false);
      setCheckoutError(
        error instanceof ApiError && error.reason === "billing_catalog_changed"
          ? "Prices changed. Go back and pick a plan again."
          : errorText(
              error,
              "Paid checkout is temporarily unavailable. Please try again.",
            ),
      );
    }
  }

  // ----------------------------------------------------------------- actions
  const validate = useCallback(
    (target: WizardStep) =>
      validateStep(target, dataRef.current, {
        name: accountName,
        availability,
        paymentsConnected,
        uploadsNeedPlan,
      }),
    [accountName, availability, paymentsConnected, uploadsNeedPlan],
  );

  async function run(action: () => Promise<void>) {
    setSaving(true);
    setFailed(null);
    try {
      await action();
    } catch (error) {
      setFailed({
        retry: () => {
          void run(action);
        },
      });
      if (error instanceof ApiError && error.message) toast.error(error.message);
    } finally {
      setSaving(false);
    }
  }

  function continueFrom() {
    const found = validate(step);
    if (Object.keys(found).length > 0) {
      setErrors(found);
      return;
    }
    switch (step) {
      case "about":
        void run(async () => {
          await updateAccountName(accountName.trim());
          saveNews();
          setStep("school");
          formRef.current?.scrollTo({ top: 0 });
        });
        return;
      case "school":
        // The school already exists when the creator came back to this step.
        if (schoolRef.current) goTo(nextStep(flow, "school"));
        else void createFlow();
        return;
      case "offer":
        goTo(nextStep(flow, "offer"));
        return;
      case "build":
        if (uploadsBusy) return;
        void run(async () => {
          const current = schoolRef.current;
          if (!current) return;
          // Payments may have been connected or removed since the form loaded.
          const connected = isPaidOffer(dataRef.current)
            ? ((await recheckPayments()) ?? paymentsConnected)
            : paymentsConnected;
          if (connected === true) {
            // Payments were just connected: the price is needed before saving.
            const priceErrors = validateBuild(dataRef.current, {
              paymentsConnected: true,
              uploadsNeedPlan,
            });
            if (priceErrors.price) {
              setErrors(priceErrors);
              return;
            }
          }
          const refs = await saveOffer(
            current.id,
            dataRef.current,
            (partial) => {
              setData((state) => ({ ...state, refs: { ...state.refs, ...partial } }));
              dataRef.current = {
                ...dataRef.current,
                refs: { ...dataRef.current.refs, ...partial },
              };
            },
            { paymentsConnected: connected === true },
          );
          setData((state) => ({ ...state, refs }));
          dataRef.current = { ...dataRef.current, refs };
          toast.success(offerSavedToast(dataRef.current));
          goTo(nextStep(flow, "build"));
        });
        return;
      case "brand":
        if (uploadsBusy) return;
        void run(async () => {
          const current = schoolRef.current;
          if (!current) return;
          await applyBranding(current.id, dataRef.current, current.name);
          await enterPlanOrLive();
        });
        return;
      case "plan":
        void openCheckout();
        return;
      default:
        return;
    }
  }

  function skip() {
    if (step === "offer") {
      patch({ offer: null });
      dataRef.current = { ...dataRef.current, offer: null };
      goTo("brand");
    } else if (step === "build") {
      goTo("brand");
    } else if (step === "brand") {
      void enterPlanOrLive();
    }
  }

  function back() {
    if (inCreating) {
      setCreating(false);
      return;
    }
    if (inCheckout) {
      setPlanMode("form");
      setSaving(false);
      return;
    }
    if (step === "brand" && data.offer === null) {
      goTo("offer");
      return;
    }
    goTo(previousStep(flow, step));
  }

  async function finishLater() {
    if (manageRef.current) {
      window.location.assign(BILLING_PAGE_HREF);
      return;
    }
    // Before a school exists only the name typed on "About you" is kept.
    const name = nameToSaveOnLeave(step, accountName);
    if (name) await updateAccountName(name).catch(() => undefined);
    try {
      if (schoolRef.current) await persist();
    } catch {
      // Leaving anyway: the draft autosaved moments ago.
    }
    window.location.assign(
      schoolRef.current ? "/" : knownSchools.length ? "/" : "/schools",
    );
  }

  async function goToDashboard() {
    setSaving(true);
    try {
      await persist("live", { status: "complete" });
      window.location.assign("/");
    } catch {
      setSaving(false);
    }
  }

  function pickOffer(choice: OfferChoice) {
    const current = dataRef.current;
    patch(
      pickOfferPatch(current, choice, {
        schoolName: school?.name ?? current.school,
        suggestion: offerSuggestion,
      }),
    );
  }

  async function adoptAiProduct(product: DetectedOffer) {
    const current = schoolRef.current;
    if (!current) return;
    try {
      const refs = await adoptProduct(
        current.id,
        product,
        dataRef.current.locale,
        dataRef.current.refs,
        () => undefined,
      );
      const kind = product.kind;
      const base = dataRef.current;
      const next: WizardData = {
        ...base,
        offer: kind,
        price: "free",
        refs,
        course:
          kind === "course"
            ? {
                ...base.course,
                title: product.title,
                description: product.description.slice(0, 160),
              }
            : base.course,
        download:
          kind === "download"
            ? {
                ...base.download,
                title: product.title,
                description: product.description,
              }
            : base.download,
      };
      setData(next);
      dataRef.current = next;
      setAiPanel(false);
      toast.success(`${product.title} is your first offer`);
      goTo("brand");
    } catch (error) {
      toast.error(errorText(error, "We couldn't use that product. Please try again."));
    }
  }

  // ------------------------------------------------------------- rendering
  const ctx: StepCtx = { data, patch, errors, disabled: saving };

  const stepCtxCreateRows = [
    {
      key: "site",
      name: "Website",
      desc: "Your homepage, plus Terms and Privacy drafts to review",
    },
    { key: "community", name: "Community", desc: "Ready for when you switch it on" },
    { key: "open", name: "Opening your school", desc: "Switching you over to it" },
  ].map((row) => ({ ...row, state: createRows[row.key] ?? ("wait" as RowState) }));

  const liveRowViews = liveKeys.map((key) => {
    const base: Record<LiveKey, { name: string; desc: string }> = {
      site: {
        name: "Website",
        desc: "Your homepage, plus Terms and Privacy drafts to review",
      },
      community: {
        name: "Community",
        desc:
          data.offer !== "community"
            ? "Ready for when you switch it on"
            : isHiddenPaidOffer(data)
              ? "Saved as a draft. Add a price to publish it"
              : "Your community and its join page",
      },
      offer: {
        name: offerTitleOr(data) || "Your offer",
        desc: isHiddenPaidOffer(data)
          ? "Saved as a draft. Add a price to publish it"
          : courseWaitsForLesson(data)
            ? "Saved as a draft. Add a live lesson to publish it"
            : downloadWaitsForFiles(data)
              ? "Saved as a draft. Add its files to publish it"
            : "Its sales page",
      },
    };
    return { key, ...base[key], state: liveRows[key] };
  });
  const liveAllDone = liveRowViews.every((row) => row.state === "done");

  const pickerCopy = planPickerCopy({
    mode: pickerMode,
    schoolName,
    schoolStatus: school?.status,
    trialDays: catalogTrialDays(catalog),
  });

  const planSummary = `${data.plan.plan === "pro" ? "Pro" : "Business"} plan, billed ${data.plan.interval === "month" ? "monthly" : "yearly"}`;

  // Preview pane content.
  let previewTitle = "Live preview";
  let previewBadge: React.ReactNode = null;
  let previewBody: React.ReactNode;
  if (aiOpen) {
    previewTitle = "Your assistant";
    previewBadge = aiBadge(ai.status);
    previewBody = (
      <AiStatusPane
        ai={ai}
        schoolName={schoolName}
        canUse={step === "build"}
        onUse={(offer) => void adoptAiProduct(offer)}
        onBackToForm={() => setAiPanel(false)}
        adminUrl={ai.detected ? `/products/${ai.detected.id}` : "/products"}
      />
    );
  } else if (step === "about") {
    previewTitle = "Where your name appears";
    previewBody = <UsesPreview name={accountName} />;
  } else if (step === "offer" && data.offer) {
    previewTitle = "What learners will see";
    previewBody = <WirePreview data={data} fullUrl={host} />;
  } else if (step === "build") {
    previewTitle = "Live preview";
    if (isPaidOffer(data) && paymentsConnected === false)
      previewBadge = <StatusBadge tone="wait">Hidden until it has a price</StatusBadge>;
    previewBody = <ProductPreview data={data} schoolName={previewSchoolName} fullUrl={host} />;
  } else {
    previewTitle =
      step === "live"
        ? "Your site"
        : step === "plan" && pickerMode !== "onboarding"
          ? "Your site"
          : inGoingLive && liveReady
            ? "Your site"
            : step === "plan" || inGoingLive
              ? "Ready to go live"
            : "Live preview";
    if (step === "live")
      previewBadge = switchingOn ? (
        <StatusBadge tone="wait">Switching on</StatusBadge>
      ) : siteOnline ? (
        <StatusBadge tone="ok">Live</StatusBadge>
      ) : (
        <StatusBadge tone="wait">Not live yet</StatusBadge>
      );
    // Back from checkout, once going live finishes the preview says what the
    // main panel says, not the picker's "Not live yet" (#1208).
    else if (step === "plan" && inGoingLive && liveReady)
      previewBadge = switchingOn ? (
        <StatusBadge tone="wait">Switching on</StatusBadge>
      ) : siteOnline ? (
        <StatusBadge tone="ok">Live</StatusBadge>
      ) : (
        <StatusBadge tone="wait">Not live yet</StatusBadge>
      );
    else if (step === "plan" && pickerCopy.badge)
      previewBadge = (
        <StatusBadge tone={pickerCopy.badge.tone}>{pickerCopy.badge.label}</StatusBadge>
      );
    previewBody = <HomePreview data={data} schoolName={previewSchoolName} fullUrl={host} />;
  }

  // Footer controls.
  const showFooter = !aiOpen && !inCheckout;
  const canBack =
    pickerMode !== "manage" &&
    flow.indexOf(step) > 0 &&
    !inGoingLive &&
    !isLast &&
    !(step === "school" && !creating && flow.indexOf(step) === 0);
  const canSkip =
    // The offer step has its own "I'll decide later".
    ["build", "brand"].includes(step) &&
    !aiOpen &&
    !saving &&
    !inGoingLive &&
    !inCreating;
  let nextLabel = "Continue";
  if (saving) nextLabel = "Saving…";
  else if (inGoingLive)
    nextLabel = liveReady ? "Continue" : "Going live…";
  else if (step === "plan") nextLabel = "Continue to checkout";
  else if (step === "build")
    nextLabel = uploadsBusy ? "Uploading…" : "Save and continue";
  else if (step === "brand")
    nextLabel = uploadsBusy
      ? "Uploading…"
      : hosted
        ? "Save and continue"
        : "Save and finish";
  else if (inCreating)
    nextLabel = createError ? "Try again" : createReady ? "Continue" : "Creating…";
  const nextBusy =
    saving ||
    (inGoingLive && !liveReady) ||
    (inCreating && !createError && !createReady);
  const nextDisabled =
    nextBusy ||
    (inGoingLive && !liveFailed && !liveReady) ||
    (step === "offer" && !data.offer) ||
    (step === "plan" && !planPricesAvailable(catalog)) ||
    ((step === "build" || step === "brand") && uploadsBusy) ||
    (step === "brand" && taglineError(data.brand.tagline) !== null) ||
    (step === "school" &&
      !inCreating &&
      (availability === "checking" ||
        availability === "taken" ||
        availability === "invalid"));

  function onNext() {
    if (inGoingLive && liveReady) {
      setLiveReady(false);
      setGoingLive(false);
      toast.success(
        siteOnline && !switchingOn ? `${schoolName} is live` : `${schoolName} is saved`,
      );
      goTo("live");
      return;
    }
    if (inCreating && createError) {
      void createFlow();
      return;
    }
    if (inCreating && createReady) {
      setCreateReady(false);
      setCreating(false);
      setStep("offer");
      formRef.current?.scrollTo({ top: 0 });
      return;
    }
    continueFrom();
  }

  const hasSchool = Boolean(school);

  if (booting) {
    return <CourseLitLoading label="Loading your setup" />;
  }
  if (bootError) {
    return (
      <div className="grid h-full place-items-center p-6">
        <p role="alert" className="max-w-md text-center text-sm text-destructive">
          {bootError}
        </p>
      </div>
    );
  }

  const form = (() => {
    if (aiOpen) {
      return (
        <AiForm
          ai={ai}
          data={data}
          schoolName={schoolName}
          backLabel={step === "live" ? "Back" : "Back to the form"}
          onBack={() => setAiPanel(false)}
        />
      );
    }
    if (inGoingLive) {
      return (
        <SetupStep
          schoolName={schoolName}
          rows={liveRowViews}
          failed={Boolean(liveFailed)}
          allDone={liveAllDone}
          paidConfirmed={paidConfirmed}
          trialEndsAt={trialEndsAt}
          online={siteOnline}
          switchingOn={switchingOn}
          planSummary={planSummary}
          onRetry={(key) => void runGoingLive(key as LiveKey)}
        />
      );
    }
    switch (step) {
      case "about":
        return (
          <AboutStep
            name={accountName}
            onName={(value) => {
              setAccountName(value);
              setErrors({});
            }}
            email={account?.email ?? ""}
            error={errors.name}
            profile={data.profile}
            onProfile={(profile) => patch({ profile })}
            news={news}
            onNews={setNews}
          />
        );
      case "school":
        return (
          <SchoolStep
            ctx={ctx}
            siteDomain={siteDomain}
            availability={availability}
            suggestions={suggestions}
            onName={setSchoolName}
            onSubdomain={setSubdomain}
            onPickSuggestion={(value) => {
              patch({ subdomain: value, subdomainTouched: true });
            }}
            creating={creating}
            createReady={createReady}
            locked={Boolean(school)}
            rows={stepCtxCreateRows}
            onRetry={() => void createFlow()}
            createError={createError}
          />
        );
      case "offer":
        return (
          <OfferStep
            choice={offerChoiceOf(data)}
            suggestion={offerSuggestion}
            onPick={pickOffer}
            onDecideLater={skip}
          />
        );
      case "build":
        return (
          <BuildStep
            ctx={ctx}
            schoolId={school?.id ?? null}
            uploadsNeedPlan={uploadsNeedPlan}
            onUpload={startUpload}
            onSelectImage={selectImage}
            onRemoveUpload={removeUpload}
            paymentsConnected={paymentsConnected}
            onRecheckPayments={recheckPayments}
          />
        );
      case "brand":
        return (
          <BrandStep
            ctx={ctx}
            schoolId={school?.id ?? null}
            uploadsNeedPlan={uploadsNeedPlan}
            onSelectImage={selectImage}
            onRemoveUpload={removeUpload}
          />
        );
      case "plan":
        return (
          <PlanStep
            ctx={ctx}
            catalog={catalog}
            schoolName={schoolName}
            fullUrl={host}
            cancelled={cancelled && planMode === "form"}
            checkoutError={checkoutError}
            checkingOut={saving}
            onOpenCheckout={() => void openCheckout()}
            onChangePlan={() => {
              setPlanMode("form");
              setSaving(false);
              setCancelled(true);
            }}
            mode={planMode}
            copy={pickerCopy}
          />
        );
      case "live":
        return (
          <LiveStep
            data={data}
            schoolName={schoolName}
            online={siteOnline}
            switchingOn={switchingOn}
            choosePlanHref={CHOOSE_PLAN_HREF}
            siteUrl={siteUrl}
            aiConnected={aiEverConnected}
            aiName={appDisplayName(ai.app)}
            onOpenAi={() => setAiPanel(true)}
          />
        );
      default:
        return null;
    }
  })();

  // "See it as a learner": the live page once the offer is published, an owner
  // preview of a course that isn't, and no button for anything else.
  const learner = learnerLink(data);
  const learnerUrl =
    learner?.kind === "site"
      ? siteUrl
      : learner?.kind === "live"
        ? `${siteUrl.replace(/\/$/, "")}${learner.path}`
        : null;

  async function openLearnerPreview() {
    const current = schoolRef.current;
    if (!current || learner?.kind !== "preview" || openingPreview) return;
    setOpeningPreview(true);
    try {
      const grant = await createPreviewGrant(current.id, learner.productId);
      const url = storefrontUrl(
        coursePreviewPath({ id: learner.productId, slug: learner.slug }, grant.token),
        current.origin ?? siteUrl,
      );
      if (url) window.open(url, "_blank", "noopener,noreferrer");
      else toast.error("This school has no public address to preview on yet.");
    } catch (error) {
      toast.error(errorText(error, "We couldn't open the preview. Please try again."));
    } finally {
      setOpeningPreview(false);
    }
  }

  return (
    <>
      <OnboardingShell
        logo={<CourseLitLogo className="size-7" />}
        productName="CourseLit"
        steps={groups.map((group, index) => ({
          key: group.key,
          label: group.label,
          skipped: group.key === "offer" && !data.offer && index < stepIndex,
          done: stepperGroupDone(group, index, stepIndex, { siteOnline }),
        }))}
        current={stepIndex}
        saveState={hasSchool && pickerMode !== "manage" ? saveState : undefined}
        onFinishLater={() => void finishLater()}
        finishLaterLabel={pickerCopy.leaveLabel}
        scrollRef={formRef}
        footer={
          showFooter ? (
            <OnboardingFooter>
              {canBack || (inCreating && !createReady) ? (
                <Button type="button" variant="ghost" onClick={back} disabled={saving}>
                  <ChevronLeft aria-hidden className="size-4" />
                  Back
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                className="hidden max-md:inline-flex"
                onClick={() => setPrevOpen(true)}
              >
                <Eye aria-hidden className="size-4" />
                Preview
              </Button>
              <span className="flex-1 max-md:hidden" />
              {canSkip ? (
                <Button type="button" variant="ghost" onClick={skip}>
                  Skip for now
                </Button>
              ) : null}
              {isLast ? (
                <>
                  {learnerUrl ? (
                    <Button type="button" variant="outline" asChild>
                      <a href={learnerUrl} target="_blank" rel="noreferrer">
                        See it as a learner
                      </a>
                    </Button>
                  ) : learner?.kind === "preview" ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={openingPreview}
                      onClick={() => void openLearnerPreview()}
                    >
                      {openingPreview ? <Spinner /> : null}
                      See it as a learner
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    className="max-md:order-3 max-md:flex-[1_1_100%]"
                    disabled={saving}
                    onClick={() => void goToDashboard()}
                  >
                    {saving ? <Spinner /> : null}
                    Go to your dashboard
                    <ArrowRight aria-hidden className="size-4" />
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  className="min-w-40 max-md:order-3 max-md:flex-[1_1_100%]"
                  disabled={nextDisabled}
                  onClick={onNext}
                >
                  {nextBusy ? <Spinner /> : null}
                  {nextLabel}
                  {nextBusy ? null : <ArrowRight aria-hidden className="size-4" />}
                </Button>
              )}
            </OnboardingFooter>
          ) : null
        }
        preview={
          <OnboardingPreview
            title={previewTitle}
            badge={previewBadge}
            open={prevOpen}
            onClose={() => setPrevOpen(false)}
          >
            {previewBody}
          </OnboardingPreview>
        }
      >
        {failed ? (
          <div
            role="alert"
            className="flex items-center gap-2.5 rounded-[var(--radius)] bg-[var(--destructive-soft)] px-3.5 py-3 text-sm"
          >
            <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
            <div className="min-w-0 flex-1">
              <b className="font-semibold">We couldn&apos;t save this step.</b> Check
              your connection and try again. Nothing you entered is lost.
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const retry = failed.retry;
                setFailed(null);
                retry();
              }}
            >
              Retry
            </Button>
          </div>
        ) : null}
        {form}
      </OnboardingShell>

      <OnboardingResumeDialog
        open={showResume}
        description={
          <>
            You&apos;re part way through setting up {schoolName}. Everything you entered
            is saved.
          </>
        }
        rows={resumeRows(
          resumeStep,
          {
            firstRun,
            // The same steps as the step bar: no Plan row while on the trial.
            hosted: showsPlanStep({
              hosted,
              firstRun,
              schoolKnown: school !== null,
              siteOnline,
              step: resumeStep,
            }),
          },
          data,
          accountName,
          trialEndsAt,
        )}
        onContinue={() => {
          markResumePrompted();
          setShowResume(false);
        }}
        onExit={() => {
          markResumePrompted();
          window.location.assign("/");
        }}
        neverAgainLabel={`Never show this again for ${schoolName}`}
        onNeverAgain={async () => {
          markResumePrompted();
          const current = schoolRef.current;
          if (current) {
            await patchOnboarding(current.id, { resumePromptHidden: true }).catch(
              () => undefined,
            );
          }
          window.location.assign("/");
        }}
      />
    </>
  );
}
