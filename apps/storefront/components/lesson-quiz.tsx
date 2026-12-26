"use client";

import type { LearnerQuiz, QuizAnswers } from "@courselit/api-contract/quiz";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import {
  LearnerBadge,
  LearnerButton,
  LearnerCard,
  LearnerCardContent,
  LearnerCheckbox,
  LearnerHeader4,
  LearnerLabel,
  LearnerRadioGroup,
  LearnerRadioGroupItem,
  LearnerText1,
  LearnerText2,
} from "@/components/themed-page-builder";
import {
  fetchLatestQuizAttempt,
  type QuizEvaluation,
  type QuizOptionMark,
  quizOptionMark,
  quizResultView,
  restoredQuizState,
  hasQuizAnswer,
  submitQuizAttempt,
  toggleQuizAnswer,
} from "@/lib/quiz-attempt";
import { learnerHeaders } from "@/lib/school";

/**
 * The learner's quiz, drawn where the author placed the Quiz block. It holds
 * the questions without answers (L1), sends `{ quizId, answers }` and shows
 * the score and pass or fail (section 5.5), with unlimited retries. On load
 * it restores the learner's latest attempt (picks and result). Only when the
 * author shows correct answers does a result carry them, and then each
 * correct option and each wrong pick is marked.
 * `gradable` is false in previews: grading needs an enrolled learner.
 */
export function LessonQuiz({
  quiz,
  productId,
  lessonId,
  gradable,
  onQuizChanged,
  onPassed,
}: {
  quiz: LearnerQuiz;
  productId: string;
  lessonId: string;
  gradable: boolean;
  onQuizChanged: () => void;
  onPassed?: () => void;
}) {
  const t = useTranslations("course");
  const baseId = useId();
  const [answers, setAnswers] = useState<QuizAnswers>({});
  const [evaluation, setEvaluation] = useState<QuizEvaluation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Once the learner picks or submits, a late restore must not undo it.
  const touched = useRef(false);
  // The block is keyed by quiz ID; its parsed quiz is a new object each render.
  const quizRef = useRef(quiz);
  quizRef.current = quiz;
  const result = evaluation ? quizResultView(evaluation) : null;

  useEffect(() => {
    if (!gradable) return;
    let active = true;
    void fetchLatestQuizAttempt({ productId, lessonId, headers: learnerHeaders }).then(
      (attempt) => {
        const restored = restoredQuizState(quizRef.current, attempt);
        if (!active || touched.current || !restored) return;
        setAnswers(restored.answers);
        setEvaluation(restored.evaluation);
      },
    );
    return () => {
      active = false;
    };
  }, [gradable, productId, lessonId]);

  function markFor(questionId: string, optionId: string): QuizOptionMark {
    return quizOptionMark(evaluation, answers, questionId, optionId);
  }

  function select(questionId: string, optionId: string, multiple: boolean) {
    touched.current = true;
    setEvaluation(null);
    setError(null);
    setAnswers((current) => toggleQuizAnswer(current, questionId, optionId, multiple));
  }

  async function submit() {
    touched.current = true;
    if (!hasQuizAnswer(answers)) {
      setError(t("quiz.errors.noAnswers"));
      return;
    }
    setError(null);
    setSubmitting(true);
    const result = await submitQuizAttempt({
      productId,
      lessonId,
      quizId: quiz.id,
      answers,
      headers: learnerHeaders,
    });
    setSubmitting(false);
    if (result.kind === "quiz_changed") {
      setError(t("quiz.errors.quizChanged"));
      onQuizChanged();
      return;
    }
    if (result.kind === "failed") {
      setError(t(`quiz.errors.${result.error}`));
      return;
    }
    setEvaluation(result.evaluation);
    if (result.evaluation.pass) onPassed?.();
  }

  return (
    <LearnerCard data-lesson-quiz={quiz.id}>
      <LearnerCardContent className="grid gap-6">
        <div className="grid gap-1">
          <LearnerHeader4>{t("quiz.title")}</LearnerHeader4>
          {quiz.passingGrade !== null ? (
            <LearnerText2 className="text-muted-foreground">
              {t("quiz.passingGrade", { grade: quiz.passingGrade })}
            </LearnerText2>
          ) : null}
        </div>
        {quiz.questions.map((question, index) => {
          const labelId = `${baseId}-${question.id}`;
          const selected = answers[question.id] ?? [];
          return (
            <div className="grid gap-3" key={question.id}>
              <LearnerText1 id={labelId}>
                {index + 1}. {question.text}
              </LearnerText1>
              {question.multiple ? (
                // biome-ignore lint/a11y/useSemanticElements: mirrors the radio group's ARIA grouping; a fieldset brings its own browser chrome.
                <div role="group" aria-labelledby={labelId} className="grid gap-2">
                  <LearnerText2 className="text-muted-foreground">
                    {t("quiz.chooseAll")}
                  </LearnerText2>
                  {question.options.map((option) => {
                    const inputId = `${labelId}-${option.id}`;
                    return (
                      <div className="flex items-center gap-2" key={option.id}>
                        <LearnerCheckbox
                          id={inputId}
                          checked={selected.includes(option.id)}
                          disabled={!gradable}
                          onCheckedChange={() => select(question.id, option.id, true)}
                        />
                        <LearnerLabel htmlFor={inputId}>{option.text}</LearnerLabel>
                        <OptionMark mark={markFor(question.id, option.id)} />
                      </div>
                    );
                  })}
                </div>
              ) : (
                <LearnerRadioGroup
                  aria-labelledby={labelId}
                  className="grid gap-2"
                  disabled={!gradable}
                  value={selected[0] ?? ""}
                  onValueChange={(optionId) => select(question.id, optionId, false)}
                >
                  {question.options.map((option) => {
                    const inputId = `${labelId}-${option.id}`;
                    return (
                      <div className="flex items-center gap-2" key={option.id}>
                        <LearnerRadioGroupItem id={inputId} value={option.id} />
                        <LearnerLabel htmlFor={inputId}>{option.text}</LearnerLabel>
                        <OptionMark mark={markFor(question.id, option.id)} />
                      </div>
                    );
                  })}
                </LearnerRadioGroup>
              )}
            </div>
          );
        })}
        {error ? (
          <LearnerText2 role="alert" className="text-destructive">
            {error}
          </LearnerText2>
        ) : null}
        {evaluation ? (
          <div role="status" className="flex flex-wrap items-center gap-2">
            {result?.kind === "graded" ? (
              // "Correct answer" is `secondary` too. The primary color can be
              // close to the destructive red, as in the Classic theme.
              <LearnerBadge variant={result.pass ? "secondary" : "destructive"}>
                {result.pass ? t("quiz.passed") : t("quiz.notPassed")}
              </LearnerBadge>
            ) : null}
            <LearnerText2>
              {/* Pass or fail is shown beside it; right answers only if the author allows. */}
              {evaluation.passingGrade === null
                ? t("quiz.submittedScore", { score: evaluation.score })
                : t("quiz.scoreWithPassingGrade", {
                    score: evaluation.score,
                    grade: evaluation.passingGrade,
                  })}
            </LearnerText2>
          </div>
        ) : null}
        {gradable ? (
          <LearnerButton
            className="w-fit"
            disabled={submitting}
            type="button"
            onClick={() => void submit()}
          >
            {submitting ? t("quiz.checking") : t("quiz.submit")}
          </LearnerButton>
        ) : (
          <LearnerText2 className="text-muted-foreground">
            {t("quiz.previewNotice")}
          </LearnerText2>
        )}
      </LearnerCardContent>
    </LearnerCard>
  );
}

/** "Correct answer" or "Your answer" beside an option under a result. */
function OptionMark({ mark }: { mark: QuizOptionMark }) {
  const t = useTranslations("course");
  if (mark === "correct") {
    return (
      <LearnerBadge variant="secondary">{t("quiz.marks.correctAnswer")}</LearnerBadge>
    );
  }
  if (mark === "wrongPick") {
    return (
      <LearnerBadge variant="destructive">{t("quiz.marks.yourAnswer")}</LearnerBadge>
    );
  }
  return null;
}
