"use client";

import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { CourseLitLoading } from "@/components/course-lit-loader";
import { LessonPageRenderer } from "@/components/lesson-page-renderer";
import { publicApiPath, useSchoolId } from "@/components/school-context";
import { ScormViewer } from "@/components/scorm-viewer";
import { LearnerButton, LearnerText2 } from "@/components/themed-page-builder";
import { readLessonPage } from "@/lib/lesson-page";
import { learnerHeaders } from "@/lib/school";

export type LearnerLesson = {
  id: string;
  title: string;
  type: "page" | "scorm" | "file";
  status: string;
  requiresEnrollment: boolean;
  sectionId: string | null;
  mediaId: string | null;
  content: Record<string, unknown> | null;
  availableAt: string | null;
};

/** A page lesson's content; SCORM and file lessons render through `LessonMediaContent`. */
export function LessonContent({
  content,
  productId,
  lessonId,
  lessonTitle = null,
  previewToken,
  onQuizChanged,
  onQuizPassed,
}: {
  content: Record<string, unknown>;
  productId: string;
  lessonId: string;
  lessonTitle?: string | null;
  previewToken: string | null;
  /** The author replaced the quiz since the lesson loaded: load it again. */
  onQuizChanged?: () => void;
  onQuizPassed?: () => void;
}) {
  const t = useTranslations("course");
  const document = readLessonPage(content);
  if (!document) {
    return (
      <LearnerText2 className="text-muted-foreground">
        {t("lesson.cannotShow")}
      </LearnerText2>
    );
  }
  return (
    <LessonPageRenderer
      document={document}
      productId={productId}
      lessonId={lessonId}
      lessonTitle={lessonTitle}
      previewToken={previewToken}
      onQuizChanged={onQuizChanged ?? reloadWindow}
      onQuizPassed={onQuizPassed}
    />
  );
}

function reloadWindow() {
  window.location.reload();
}

type FileButtonTranslator = (
  key: "download.file" | "download.fileNamed" | "lesson.openFile",
  values?: { fileName: string },
) => string;

/** The file button's text. Compact buttons say only "Download", so their
 * accessible name keeps the file name. */
export function mediaFileButtonLabel(
  t: FileButtonTranslator,
  fileName: string,
  compact: boolean,
): { text: string; ariaLabel: string | undefined } {
  return compact
    ? { text: t("download.file"), ariaLabel: t("download.fileNamed", { fileName }) }
    : { text: t("lesson.openFile", { fileName }), ariaLabel: undefined };
}

export function LessonMediaContent({
  productId,
  lesson,
  previewToken,
  compact = false,
}: {
  productId: string;
  lesson: LearnerLesson;
  previewToken: string | null;
  /** A short "Download" button, for a file listed beside its title. */
  compact?: boolean;
}) {
  const t = useTranslations("course");
  const schoolId = useSchoolId();
  const [media, setMedia] = useState<{
    url: string;
    thumbnailUrl: string | null;
    fileName: string;
    mimeType: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setMedia(null);
    setFailed(false);
    setLoading(true);
    if (!lesson.mediaId) {
      setLoading(false);
      return;
    }
    let active = true;
    const base = previewToken
      ? `/api/v1/preview/products/${encodeURIComponent(productId)}/lessons/${encodeURIComponent(lesson.id)}/media`
      : publicApiPath(
          schoolId,
          // A SCORM package opens from our own copy, so it needs no fresh link.
          `/products/${encodeURIComponent(productId)}/lessons/${encodeURIComponent(lesson.id)}/media${lesson.type === "scorm" ? "?stored=true" : ""}`,
        );
    void fetch(base, {
      credentials: "include",
      cache: "no-store",
      headers: learnerHeaders(
        previewToken ? { "x-preview-token": previewToken } : undefined,
      ),
    })
      .then(async (response) => {
        if (!active) return;
        if (!response.ok) {
          setFailed(true);
          setLoading(false);
          return;
        }
        setMedia(
          (await response.json()) as {
            url: string;
            thumbnailUrl: string | null;
            fileName: string;
            mimeType: string;
          },
        );
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setFailed(true);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [lesson.id, lesson.mediaId, lesson.type, previewToken, productId, schoolId]);

  if (loading) return <CourseLitLoading label={t("lesson.loadingMedia")} />;
  if (failed || !media)
    return (
      <LearnerText2 className="text-muted-foreground">
        {t("lesson.mediaUnavailable")}
      </LearnerText2>
    );
  if (lesson.type === "scorm") {
    if (previewToken) {
      return (
        <LearnerText2 className="text-muted-foreground">
          {t("lesson.scormAfterEnrollment")}
        </LearnerText2>
      );
    }
    const launchUrl =
      lesson.content && typeof lesson.content.launchUrl === "string"
        ? lesson.content.launchUrl
        : "index.html";
    const objectives = Array.isArray(lesson.content?.objectives)
      ? lesson.content.objectives.filter((id): id is string => typeof id === "string")
      : [];
    return (
      <ScormViewer
        productId={productId}
        lessonId={lesson.id}
        launchUrl={launchUrl}
        objectives={objectives}
      />
    );
  }
  const label = mediaFileButtonLabel(t, media.fileName, compact);
  return (
    <LearnerButton asChild variant="outline" className="w-fit">
      <a
        href={media.url}
        download={media.fileName}
        target="_blank"
        rel="noreferrer"
        aria-label={label.ariaLabel}
      >
        <Download aria-hidden className="size-4" />
        {label.text}
      </a>
    </LearnerButton>
  );
}
