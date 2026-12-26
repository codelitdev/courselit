import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyWizardData, type LessonKind, type OfferKind } from "./flow";
import { BrandStep, BuildStep, type StepCtx } from "./steps";

function ctxFor(offer: OfferKind, lessonKind: LessonKind = "text"): StepCtx {
  const data = emptyWizardData();
  return {
    data: { ...data, offer, course: { ...data.course, lessonKind } },
    patch: () => {},
    errors: {},
    disabled: false,
  };
}

const build = (ctx: StepCtx, uploadsNeedPlan: boolean) =>
  renderToStaticMarkup(
    <BuildStep
      ctx={ctx}
      schoolId="sch_1"
      uploadsNeedPlan={uploadsNeedPlan}
      onUpload={() => {}}
      onSelectImage={() => {}}
      onRemoveUpload={() => {}}
      paymentsConnected={false}
      onRecheckPayments={async () => false}
    />,
  );

const brand = (uploadsNeedPlan: boolean) =>
  renderToStaticMarkup(
    <BrandStep
      ctx={ctxFor("course")}
      schoolId="sch_1"
      uploadsNeedPlan={uploadsNeedPlan}
      onSelectImage={() => {}}
      onRemoveUpload={() => {}}
    />,
  );

describe("wizard uploads of a school without a plan (#1393)", () => {
  test("offers no upload and says when files can be added", () => {
    const files = build(ctxFor("download"), true);
    expect(files).not.toContain("Add files");
    expect(files).toContain("You can add files after choosing a plan.");

    const course = build(ctxFor("course", "video"), true);
    expect(course).not.toContain("Upload a");
    expect(course).toContain("You can add a cover image after choosing a plan.");
    expect(course).toContain("You can add the video after choosing a plan.");
    expect(course).not.toContain("published as soon as you continue");

    expect(brand(true)).not.toContain("Upload logo");
    expect(brand(true)).toContain("You can add a logo after choosing a plan.");
  });

  test("changes nothing for a school with a plan", () => {
    expect(build(ctxFor("download"), false)).toContain("Add files");
    const course = build(ctxFor("course", "video"), false);
    expect(course).toContain("Upload a cover image");
    expect(course).toContain("Upload a video");
    expect(brand(false)).toContain("Upload logo");
    for (const html of [build(ctxFor("download"), false), course, brand(false)]) {
      expect(html).not.toContain("after choosing a plan");
    }
  });
});
