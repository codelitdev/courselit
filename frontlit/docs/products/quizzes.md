---
title: Quizzes
description: Add a Quiz block to a page lesson, mark the correct answers, set a passing grade, choose whether learners see the correct answers, and learn how scoring and completion work.
nav_order: 60
---

A **Quiz** is a block you add to a [page lesson](/docs/products/lesson-types). Learners answer its multiple-choice questions and get a score straight away. A lesson can hold one quiz, and learners must pass it before they can mark the lesson complete.

## Add a quiz

In the lesson editor, type `/` on an empty line (or select **Insert**) and choose **Quiz** under **Interactive**. Once the page has a quiz, the **Quiz** entry is greyed out with the note "A lesson holds one quiz".

![A Quiz block in the lesson editor, with a multiple-answer question and the passing grade](https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/assets/docs/lessons/quiz-block.png)

## Write the questions

The block starts with **Question #1**. For each question:

1. Type the question in **Enter question**.
2. Fill in each option. Select **Add option** to add more.
3. Tick the checkbox next to every correct option.

Select **Add question** to add another question. Use the trash icons to delete a question or an option, and the arrow to collapse a question.

A question with one correct option is a single-answer question: learners pick one option. Tick more than one and it becomes a multiple-answer question, labelled **Multiple answers**: learners see "Choose all that apply." and can pick several.

A quiz can have up to 100 questions, and a question up to 20 options.

### Before you can publish

You can keep saving a quiz while you write it. To publish the page or make the lesson live, every question needs text, at least two options with text, and at least one correct option. Until then, a message above the page tells you what to fix.

## Set a passing grade

Below the questions, **Graded quiz** controls whether learners must reach a score.

| Setting | Effect |
| --- | --- |
| Graded quiz on | Learners must score at least the **Passing grade (%)**, a number from 0 to 100. The default is 70. The editor reads, for example, "Learners need 70% to pass before they can mark the lesson complete." |
| Graded quiz off | "Without a pass mark, every attempt passes." Learners still see their score. |

## Show the correct answers

Below the passing grade, **Show correct answers after submitting** controls whether learners find out which options were correct.

| Setting | Effect |
| --- | --- |
| Off (the default) | Learners only see their score. The hint under each question reads "Learners never see which ones are correct." |
| On | After each attempt, learners see **Correct answer** next to every correct option and **Your answer** next to each wrong option they picked. The hint reads "Learners see which ones are correct after they submit." |

Quizzes made before this setting existed keep it off. You can turn it on or off at any time; the change applies once you publish the page, including to learners' earlier attempts.

## How scoring works

Each correct option a learner chooses earns one point. The score is the points earned as a percentage of all correct options in the quiz. Two rules stop a learner from passing by ticking everything:

- In a single-answer question, a learner can choose only one option.
- In a multiple-answer question, each wrong option chosen cancels one correct option. A question never scores below zero.

For example, a quiz with one single-answer question and one question with two correct options has three points in total. A learner who gets the first question right and picks both correct options in the second, plus a wrong one, scores 2 of 3, or 66.67%.

## What learners see

Learners answer the questions and select **Submit answers**. CourseLit grades the attempt. On a graded quiz it shows **Passed** or **Not passed** with their score, for example "Score: 66.67% · Passing grade: 70%". On a quiz without a passing grade it shows "Answers submitted" with the score, for example "Answers submitted · Score: 50.00%".

![A learner's quiz attempt marked Not passed with a score of 66.67%](https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/assets/docs/lessons/quiz-result.png)

- Learners see which answers were correct only if you turn on [Show correct answers after submitting](#show-the-correct-answers), and then only in the result of an attempt. The correct answers are never part of the page, so they can't be found there before submitting.
- CourseLit keeps each learner's answers. When they come back to the lesson or reload the page, the quiz shows their last attempt: the options they picked and its result. They can change their answers and submit again.
- A learner can try again as many times as they like. Very many attempts in a short time are paused for a few minutes.
- If you change the quiz while a learner has it open, they are told "This quiz has changed since you opened it." and get the new version.

## Completion

A learner can't select **Mark complete** on a lesson with a quiz until they have passed it; they see "Pass the quiz to complete this lesson." Passing doesn't complete the lesson on its own: the learner still selects **Mark complete**.

So a quiz must be passed before its lesson counts towards finishing the course and earning a [certificate](/docs/products/certificates).

## Limits

- Only learners with access can take a quiz. A lesson with a quiz can't be a [free preview](/docs/products/free-preview-lessons).
- When you [preview a course](/docs/products/preview-a-course), you see the questions but can't submit them: "Enrolled learners answer this quiz to complete the lesson."
