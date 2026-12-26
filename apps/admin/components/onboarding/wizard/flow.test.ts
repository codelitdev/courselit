import { describe, expect, it } from "bun:test";
import {
  TAGLINE_MAX,
  taglineError,
  AI_TIMEOUT_MS,
  aiPromptFor,
  aiStatusAfterPoll,
  buildFlow,
  canSubmitSubdomain,
  buildCopy,
  deriveSiteDomain,
  detectLocaleDefaults,
  ERROR_COPY,
  emptyWizardData,
  hasNewConnection,
  hasUploadsInFlight,
  isValidSubdomain,
  LANGUAGES,
  nextStep,
  laterItems,
  liveSubtitle,
  offerSavedToast,
  offerSharePath,
  parseDraft,
  previousStep,
  resolveResumeStep,
  resumeRows,
  sanitizeSubdomainInput,
  serializeDraft,
  subdomainFromName,
  showsPlanStep,
  stepperGroups,
  stepperIndex,
  stepperGroupDone,
  nameToSaveOnLeave,
  paymentsRecheckMessage,
  toServerStep,
  type UploadedFile,
  validateBuild,
  validateSchool,
} from "./flow";

const file = (over: Partial<UploadedFile> = {}): UploadedFile => ({
  id: "f1",
  name: "guide.pdf",
  size: 2048,
  mediaId: "m1",
  url: "https://media.example/guide.pdf",
  thumbnailUrl: null,
  mimeType: "application/pdf",
  status: "done",
  pct: 100,
  ...over,
});

describe("step flow", () => {
  it("includes about only on first run and plan only when hosted", () => {
    expect(buildFlow({ firstRun: true, hosted: true, hasOffer: true })).toEqual([
      "about",
      "school",
      "offer",
      "build",
      "brand",
      "plan",
      "live",
    ]);
    expect(buildFlow({ firstRun: false, hosted: false, hasOffer: false })).toEqual([
      "school",
      "offer",
      "brand",
      "live",
    ]);
  });

  it("moves forward and back, clamping at the ends", () => {
    const flow = buildFlow({ firstRun: false, hosted: false, hasOffer: true });
    expect(nextStep(flow, "offer")).toBe("build");
    expect(nextStep(flow, "live")).toBe("live");
    expect(previousStep(flow, "build")).toBe("offer");
    expect(previousStep(flow, "school")).toBe("school");
  });

  it("groups offer and build in one stepper entry", () => {
    const groups = stepperGroups({ firstRun: true, hosted: true });
    expect(groups.map((group) => group.label)).toEqual([
      "You",
      "School",
      "First offer",
      "Your site",
      "Plan",
      "Live",
    ]);
    expect(stepperIndex(groups, "build")).toBe(stepperIndex(groups, "offer"));
    expect(stepperGroups({ firstRun: false, hosted: false }).map((g) => g.key)).toEqual(
      ["school", "offer", "site", "live"],
    );
  });

  it("never stores the about step and resumes sensibly", () => {
    expect(toServerStep("about")).toBe("school");
    expect(toServerStep("brand")).toBe("brand");
    expect(resolveResumeStep("build", { hosted: true, hasOffer: false })).toBe("brand");
    expect(resolveResumeStep("plan", { hosted: false, hasOffer: true })).toBe("live");
    expect(resolveResumeStep("school", { hosted: true, hasOffer: true })).toBe("offer");
    expect(resolveResumeStep("brand", { hosted: true, hasOffer: true })).toBe("brand");
  });
});

describe("subdomain rules", () => {
  it("accepts 3 to 63 lowercase letters, digits and single hyphens", () => {
    expect(isValidSubdomain("inkwell-studio")).toBe(true);
    expect(isValidSubdomain("abc")).toBe(true);
    expect(isValidSubdomain("ab")).toBe(false);
    expect(isValidSubdomain("-abc")).toBe(false);
    expect(isValidSubdomain("abc-")).toBe(false);
    expect(isValidSubdomain("a--b")).toBe(false);
    expect(isValidSubdomain("Abc")).toBe(false);
    expect(isValidSubdomain("a".repeat(64))).toBe(false);
    expect(isValidSubdomain("a".repeat(63))).toBe(true);
  });

  it("suggests a subdomain from the school's name", () => {
    expect(subdomainFromName("  Café  Münster!! ")).toBe("cafe-munster");
    expect(subdomainFromName("Lena’s Template Shop")).toBe("lenas-template-shop");
    expect(subdomainFromName("---")).toBe("");
    expect(subdomainFromName("a".repeat(80)).length).toBe(63);
  });

  it("sanitizes typed subdomains", () => {
    expect(sanitizeSubdomainInput("My School!")).toBe("my-school");
    expect(sanitizeSubdomainInput("Bad Address")).toBe("bad-address");
    expect(sanitizeSubdomainInput("bad  _address")).toBe("bad-address");
    // A space typed at the end stays a hyphen, so the next word can follow.
    expect(sanitizeSubdomainInput("bad ")).toBe("bad-");
    expect(sanitizeSubdomainInput("lena's")).toBe("lenas");
    expect(sanitizeSubdomainInput("a--b")).toBe("a-b");
  });

  it("only submits an available, valid address", () => {
    expect(canSubmitSubdomain("ok", "inkwell")).toBe(true);
    expect(canSubmitSubdomain("checking", "inkwell")).toBe(false);
    expect(canSubmitSubdomain("taken", "inkwell")).toBe(false);
    expect(canSubmitSubdomain("ok", "no")).toBe(false);
  });
});

describe("locale defaults", () => {
  it("prefills currency and language from the browser locale", () => {
    expect(detectLocaleDefaults("en-GB")).toEqual({ currency: "GBP", language: "en" });
    expect(detectLocaleDefaults("de-DE")).toEqual({ currency: "EUR", language: "de" });
    expect(detectLocaleDefaults("hi-IN").currency).toBe("INR");
  });

  it("prefills the supported learner language for other regions", () => {
    expect(detectLocaleDefaults("pt-PT").language).toBe("pt-BR");
    expect(detectLocaleDefaults("pt-BR").language).toBe("pt-BR");
    expect(detectLocaleDefaults("es-MX").language).toBe("es");
    expect(detectLocaleDefaults("it-IT").language).toBe("it");
  });

  it("offers exactly the learner languages, named in their own language", () => {
    expect(LANGUAGES.map((item) => item.value)).toEqual([
      "en",
      "es",
      "fr",
      "de",
      "pt-BR",
      "it",
    ]);
    expect(LANGUAGES.find((item) => item.value === "de")?.label).toBe("Deutsch");
  });

  it("falls back for unsupported languages and missing regions", () => {
    expect(detectLocaleDefaults("hi-IN").language).toBe("en");
    expect(detectLocaleDefaults("ja-JP").language).toBe("en");
    expect(detectLocaleDefaults("fr").currency).toBe("USD");
    expect(detectLocaleDefaults(undefined).language).toBe("en");
  });
});

describe("validation", () => {
  it("requires a school name and an available address", () => {
    expect(validateSchool({ school: "", subdomain: "abc" }, "ok").school).toBeDefined();
    expect(
      validateSchool({ school: "A", subdomain: "ab" }, "ok").subdomain,
    ).toBeDefined();
    expect(
      validateSchool({ school: "A", subdomain: "abc" }, "taken").subdomain,
    ).toBeDefined();
    expect(validateSchool({ school: "A", subdomain: "abc" }, "ok")).toEqual({});
    expect(
      validateSchool({ school: "paypal.com support", subdomain: "abc" }, "ok").school,
    ).toBe(ERROR_COPY.schoolLink);
    expect(
      validateSchool({ school: "x".repeat(81), subdomain: "abc" }, "ok").school,
    ).toBe(ERROR_COPY.schoolLong);
    expect(
      validateSchool({ school: "St. Mary's Guitar School", subdomain: "abc" }, "ok"),
    ).toEqual({});
  });

  it("validates each offer form", () => {
    const course = emptyWizardData();
    course.offer = "course";
    expect(validateBuild(course).title).toBeDefined();
    course.course.title = "Watercolour Basics";
    expect(validateBuild(course)).toEqual({});

    const community = emptyWizardData();
    community.offer = "community";
    community.community.name = "Circle";
    community.community.join = "request";
    community.community.question = " ";
    expect(validateBuild(community).question).toBeDefined();

    const download = emptyWizardData();
    download.offer = "download";
    download.download.title = "Guide";
    expect(validateBuild(download).files).toBeDefined();
    download.download.files = [file({ status: "uploading", mediaId: null })];
    expect(validateBuild(download).files).toBeDefined();
    download.download.files = [file()];
    expect(validateBuild(download)).toEqual({});
  });

  it("lets a download without files through only while the school has no plan (#1393)", () => {
    const data = emptyWizardData();
    data.offer = "download";
    expect(validateBuild(data, { uploadsNeedPlan: true })).toEqual({
      title: ERROR_COPY.downloadTitle,
    });
    data.download.title = "Guide";
    expect(validateBuild(data, { uploadsNeedPlan: true })).toEqual({});
    expect(validateBuild(data, { uploadsNeedPlan: false }).files).toBe(ERROR_COPY.files);

    expect(buildCopy("download", { uploadsNeedPlan: true }).sub).toContain("chosen a plan");
    expect(buildCopy("download").sub).toBe("Upload your files and set a price.");
    expect(offerSavedToast(data)).toContain("saved as a draft");
    data.refs = { productId: "prd_1", published: false };
    expect(liveSubtitle(data)).toContain("Add its files to publish it");
    expect(laterItems(data)).toEqual(["Add files to publish Guide"]);
  });

  it("detects uploads in flight", () => {
    const data = emptyWizardData();
    expect(hasUploadsInFlight(data)).toBe(false);
    data.course.cover = file({ status: "uploading" });
    expect(hasUploadsInFlight(data)).toBe(true);
  });
});

describe("draft serialization", () => {
  it("round-trips finished data and drops in-flight uploads", () => {
    const data = emptyWizardData({ currency: "GBP", language: "en" });
    data.school = "Inkwell Studio";
    data.subdomain = "inkwell-studio";
    data.offer = "download";
    data.price = "paid";
    data.download.title = "Guide";
    data.download.files = [
      file(),
      file({ id: "f2", status: "uploading", mediaId: null }),
    ];
    data.course.cover = file({ id: "c", status: "uploading", mediaId: null });
    data.brand.tagline = "Painting lessons";
    data.refs = { productId: "p1", fileLessons: { f1: "l1" } };

    const restored = parseDraft(JSON.parse(JSON.stringify(serializeDraft(data))));
    expect(restored.school).toBe("Inkwell Studio");
    expect(restored.offer).toBe("download");
    expect(restored.price).toBe("paid");
    expect(restored.download.files).toHaveLength(1);
    expect(restored.download.files[0]?.status).toBe("done");
    expect(restored.course.cover).toBeNull();
    expect(restored.brand.tagline).toBe("Painting lessons");
    expect(restored.refs.productId).toBe("p1");
    expect(restored.refs.fileLessons).toEqual({ f1: "l1" });
  });

  it("restores a saved language as a supported one", () => {
    expect(parseDraft({ locale: "pt" }).locale).toBe("pt-BR");
    expect(parseDraft({ locale: "hi" }).locale).toBe("en");
    expect(parseDraft({ locale: "it" }).locale).toBe("it");
  });

  it("tolerates empty and malformed drafts", () => {
    expect(parseDraft({}).offer).toBeNull();
    expect(parseDraft(null).brand.themeId).toBe("classic");
    const weird = parseDraft({
      offer: "banana",
      price: 4,
      course: "nope",
      download: { files: [{ id: 1 }, "x"] },
      brand: { tagline: "x".repeat(200) },
    });
    expect(weird.offer).toBeNull();
    expect(weird.price).toBe("free");
    expect(weird.download.files).toEqual([]);
    expect(weird.brand.tagline.length).toBe(90);
  });
});

describe("copy helpers", () => {
  it("builds share paths", () => {
    const data = emptyWizardData();
    data.offer = "community";
    expect(offerSharePath(data)).toBe("/join");
    data.offer = "course";
    data.course.title = "Watercolour Basics";
    expect(offerSharePath(data)).toBe("/p/watercolour-basics");
    data.refs.productSlug = "wc-basics";
    expect(offerSharePath(data)).toBe("/p/wc-basics");
    data.offer = null;
    expect(offerSharePath(data)).toBe("");
  });

  it("tailors the AI prompt to the offer", () => {
    expect(aiPromptFor("course", "Inkwell", "Watercolour")).toContain("Watercolour");
    expect(aiPromptFor("community", "Inkwell", "")).toContain("Inkwell community");
    expect(aiPromptFor("download", "Inkwell", "")).toContain("[your guide]");
    expect(aiPromptFor(null, "", "")).toContain("your school");
  });

  it("builds out an offer the wizard already created instead of making another (#1088)", () => {
    const course = aiPromptFor("course", "Inkwell", "Watercolour", true);
    expect(course).not.toContain("Create a course");
    expect(course).toContain("to the course “Watercolour”");
    expect(aiPromptFor("download", "Inkwell", "Guide", true)).toContain("free download “Guide”");
    expect(aiPromptFor("course", "Inkwell", "", true)).toContain("Create a course");
  });

  it("drops the email step from older drafts", () => {
    const restored = parseDraft({ school: "Inkwell", email: { line1: "18 Harbour Lane" } });
    expect(restored).not.toHaveProperty("email");
  });
});

describe("assistant connection polling", () => {
  it("moves to connected, detected and timed out", () => {
    const base = {
      newConnection: false,
      newProduct: false,
      waitingSince: 0,
      now: 1000,
    };
    expect(aiStatusAfterPoll({ ...base, current: "waiting" })).toBe("waiting");
    expect(
      aiStatusAfterPoll({ ...base, current: "waiting", newConnection: true }),
    ).toBe("connected");
    expect(aiStatusAfterPoll({ ...base, current: "connected", newProduct: true })).toBe(
      "detected",
    );
    expect(
      aiStatusAfterPoll({ ...base, current: "waiting", now: AI_TIMEOUT_MS + 1 }),
    ).toBe("failed");
    expect(
      aiStatusAfterPoll({ ...base, current: "connected", now: AI_TIMEOUT_MS + 1 }),
    ).toBe("connected");
  });

  it("notices new or newly used connections", () => {
    const baseline = [{ id: "a", lastUsedAt: null }];
    expect(hasNewConnection(baseline, [{ id: "a", lastUsedAt: null }], 0)).toBe(false);
    expect(
      hasNewConnection(baseline, [...baseline, { id: "b", lastUsedAt: null }], 0),
    ).toBe(true);
    expect(
      hasNewConnection(
        baseline,
        [{ id: "a", lastUsedAt: new Date(5000).toISOString() }],
        1000,
      ),
    ).toBe(true);
  });
});

describe("site domain", () => {
  it("learns the domain from an existing school", () => {
    expect(
      deriveSiteDomain(
        [{ subdomain: "inkwell", storefrontHost: "inkwell.courselit.app" }],
        "x",
      ),
    ).toBe("courselit.app");
  });

  it("falls back to the admin hostname", () => {
    expect(deriveSiteDomain([], "admin.courselit.app")).toBe("courselit.app");
    expect(deriveSiteDomain([], "localhost")).toBe("localhost");
    expect(
      deriveSiteDomain([{ subdomain: "a", storefrontHost: null }], "courselit.app"),
    ).toBe("courselit.app");
  });
});

describe("resume summary", () => {
  const env = { firstRun: false, hosted: true };
  const plan = (trialEndsAt: string | null) =>
    resumeRows("offer", env, emptyWizardData(), "Owner", trialEndsAt).find(
      (row) => row.key === "plan",
    )?.desc;

  it("asks for a plan when the school has none", () => {
    expect(plan(null)).toBe("Choose a CourseLit plan to go live");
  });

  it("names the end of a running trial instead", () => {
    expect(plan("2026-11-28T12:00:00.000Z")).toStartWith("Free trial until");
  });
});

describe("showsPlanStep", () => {
  const base = {
    hosted: true,
    firstRun: false,
    schoolKnown: false,
    siteOnline: true,
    step: "brand" as const,
  };

  it("never shows Plan on a self-hosted install", () => {
    expect(showsPlanStep({ ...base, hosted: false, step: "plan" })).toBe(false);
  });

  it("hides Plan for a first school, which always gets the trial", () => {
    expect(showsPlanStep({ ...base, firstRun: true })).toBe(false);
  });

  it("shows Plan for an additional school before it exists", () => {
    expect(showsPlanStep(base)).toBe(true);
  });

  it("follows the school's own status once it exists", () => {
    expect(showsPlanStep({ ...base, schoolKnown: true, siteOnline: true })).toBe(false);
    expect(showsPlanStep({ ...base, schoolKnown: true, siteOnline: false })).toBe(true);
  });

  it("keeps Plan while the wizard is on it", () => {
    expect(
      showsPlanStep({
        ...base,
        firstRun: true,
        schoolKnown: true,
        siteOnline: true,
        step: "plan",
      }),
    ).toBe(true);
  });

  it("keeps counting Plan on the last screen once it was shown", () => {
    const live = { ...base, schoolKnown: true, siteOnline: true, step: "live" as const };
    expect(showsPlanStep({ ...live, planVisited: true })).toBe(true);
    expect(showsPlanStep({ ...live, planVisited: false })).toBe(false);
    expect(showsPlanStep({ ...live, planVisited: true, hosted: false })).toBe(false);
  });
});

describe("taglineError (#1092)", () => {
  it("accepts a tagline up to the limit", () => {
    expect(taglineError("")).toBeNull();
    expect(taglineError("x".repeat(TAGLINE_MAX))).toBeNull();
  });

  it("asks to shorten a longer tagline instead of cutting it", () => {
    expect(taglineError("x".repeat(TAGLINE_MAX + 1))).toBe(
      "Shorten your tagline to 90 characters or fewer.",
    );
  });
});

describe("setup wizard small defects (#1171)", () => {
  it("keeps the name typed on About you when leaving with Finish later", () => {
    expect(nameToSaveOnLeave("about", "  Sana Iqbal ")).toBe("Sana Iqbal");
    expect(nameToSaveOnLeave("about", "   ")).toBeNull();
    expect(nameToSaveOnLeave("school", "Sana Iqbal")).toBeNull();
  });

  it("says when payments still aren't connected after the check", () => {
    expect(paymentsRecheckMessage(true)).toBeNull();
    expect(paymentsRecheckMessage(false)).toContain("still aren't connected");
    expect(paymentsRecheckMessage(null)).toContain("couldn't check");
  });

  it("ticks Plan only when the school is covered by a plan", () => {
    const groups = stepperGroups({ firstRun: false, hosted: true });
    const live = stepperIndex(groups, "live");
    const plan = groups.findIndex((group) => group.key === "plan");
    const site = groups.findIndex((group) => group.key === "site");
    // Saved while the school still waits for a plan: Plan was never shown.
    expect(stepperGroupDone(groups[plan], plan, live, { siteOnline: false })).toBe(false);
    expect(stepperGroupDone(groups[site], site, live, { siteOnline: false })).toBe(true);
    // Covered by a plan (paid or trial): Plan is done like the others.
    expect(stepperGroupDone(groups[plan], plan, live, { siteOnline: true })).toBe(true);
    // Steps ahead are never done.
    expect(stepperGroupDone(groups[live], live, live, { siteOnline: true })).toBe(false);
  });
});
