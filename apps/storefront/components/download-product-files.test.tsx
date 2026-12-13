import { describe, expect, it } from "bun:test";
import { getLearnerMessages } from "@courselit/learner-i18n";
import { renderToString } from "react-dom/server";
import { IntlProvider } from "use-intl";
import { DownloadProductFiles } from "@/components/download-product-files";
import type { LearnerLesson } from "@/components/lesson-viewer";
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

  it("tells a learner without access to enroll", () => {
    const html = render([{ id: "lsn_1", title: "planner-a.pdf" } as LearnerLesson]);
    expect(html).toContain(getLearnerMessages("en").course.lesson.enrollToRead);
  });
});
