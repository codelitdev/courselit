import { describe, expect, it } from "bun:test";
import { createLearnerTranslator, getLearnerMessages } from "@courselit/learner-i18n";
import { renderToString } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { hasAvailableFile } from "@/components/download-product-action";
import { DownloadProductFiles } from "@/components/download-product-files";
import { type LearnerLesson, mediaFileButtonLabel } from "@/components/lesson-viewer";
import { SchoolProvider } from "@/components/school-context";

function render(lessons: LearnerLesson[]) {
  return renderToString(
    <IntlProvider locale="en" messages={getLearnerMessages("en")} timeZone="UTC">
      <SchoolProvider schoolId="sch_1">
        <DownloadProductFiles productId="prd_1" lessons={lessons} previewToken={null} />
      </SchoolProvider>
    </IntlProvider>,
  );
}

describe("DownloadProductFiles", () => {
  it("lists each file without course actions", () => {
    const html = render([
      { id: "lsn_1", title: "planner-a.pdf", mediaId: "med_1" } as LearnerLesson,
      { id: "lsn_2", title: "planner-b.txt", mediaId: "med_2" } as LearnerLesson,
    ]);
    expect(html).toContain("planner-a.pdf");
    expect(html).toContain("planner-b.txt");
    expect(html).toContain('id="lesson-lsn_1"');
    expect(html).not.toContain("Mark complete");
    expect(html).not.toContain("Open lesson");
    expect(html).not.toContain("/dashboard/courses/prd_1/lsn_1");
  });

  it("tells a learner without access to get the download", () => {
    const html = render([{ id: "lsn_1", title: "planner-a.pdf" } as LearnerLesson]);
    expect(html).toContain(getLearnerMessages("en").course.lesson.getToDownload);
  });

  it("says a dripped file, not a lesson, unlocks later (#1204)", () => {
    const html = render([
      {
        id: "lsn_1",
        title: "planner-a.pdf",
        availableAt: "2027-01-15T10:00:00.000Z",
      } as LearnerLesson,
    ]);
    expect(html).toContain("This file unlocks on Jan 15, 2027");
    expect(html).not.toContain("This lesson unlocks");
  });
});

describe("hasAvailableFile", () => {
  it("offers the archive only once a file can be downloaded", () => {
    expect(hasAvailableFile(undefined)).toBe(false);
    expect(hasAvailableFile([{ mediaId: null }, {}])).toBe(false);
    expect(hasAvailableFile([{ mediaId: null }, { mediaId: "med_1" }])).toBe(true);
  });
});

describe("mediaFileButtonLabel", () => {
  const { t } = createLearnerTranslator("en");
  const course = (key: string, values?: { fileName: string }) =>
    t(`course.${key}` as never, values as never);

  it("says Download beside a listed file and keeps the file name for screen readers", () => {
    expect(mediaFileButtonLabel(course, "planner-a.pdf", true)).toEqual({
      text: "Download",
      ariaLabel: "Download planner-a.pdf",
    });
  });

  it("names the file on a lesson page", () => {
    expect(mediaFileButtonLabel(course, "planner-a.pdf", false)).toEqual({
      text: "Open planner-a.pdf",
      ariaLabel: undefined,
    });
  });
});
