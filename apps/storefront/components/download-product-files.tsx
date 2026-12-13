"use client";

import { useFormatter, useTranslations } from "use-intl";
import {
  type LearnerLesson,
  LessonContent,
  LessonMediaContent,
} from "@/components/lesson-viewer";
import { LearnerHeader4, LearnerText2 } from "@/components/themed-page-builder";

/** The files of a digital download, listed on its learner page. A download
 * is not a course: its files have no lesson page and no progress to mark. */
export function DownloadProductFiles({
  productId,
  lessons,
  previewToken,
}: {
  productId: string;
  lessons: LearnerLesson[];
  previewToken: string | null;
}) {
  const t = useTranslations("course");
  const format = useFormatter();
  return lessons.map((lesson) => (
    <article
      id={`lesson-${lesson.id}`}
      key={lesson.id}
      className="grid gap-4 scroll-mt-6"
    >
      <LearnerHeader4>{lesson.title}</LearnerHeader4>
      {lesson.mediaId ? (
        <LessonMediaContent
          productId={productId}
          lesson={lesson}
          previewToken={previewToken}
        />
      ) : lesson.content && Object.keys(lesson.content).length > 0 ? (
        <LessonContent
          content={lesson.content}
          lessonId={lesson.id}
          lessonTitle={lesson.title}
          productId={productId}
          previewToken={previewToken}
        />
      ) : (
        <LearnerText2 className="text-muted-foreground">
          {lesson.availableAt
            ? t("lesson.unlocksOn", {
                date: format.dateTime(new Date(lesson.availableAt), {
                  dateStyle: "medium",
                  timeStyle: "short",
                }),
              })
            : t("lesson.enrollToRead")}
        </LearnerText2>
      )}
    </article>
  ));
}
