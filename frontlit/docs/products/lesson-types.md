---
title: Lesson types
description: Write lessons as pages built from blocks (text, video, audio, PDF, files, embeds, callouts, a quiz and live sessions), or upload a SCORM package.
nav_order: 50
---

A course lesson is one of two types:

| Type | What it is |
| --- | --- |
| Page | A lesson you write in the full-screen editor, built from blocks: text, images, video, audio, PDF, files, embeds, callouts and one quiz, in any order. |
| SCORM | A package made in a SCORM authoring tool. Needs the Business plan on hosted CourseLit. See [SCORM lessons](/docs/products/scorm). |

You pick the type when you create the lesson, and it can't change afterwards. Most lessons are pages.

A [digital download](/docs/products/digital-downloads) doesn't have lessons. Its **Files** tab holds the files buyers download.

## Create a lesson

On the product's **Content** tab, select **Add lesson** at the bottom of a section. The **Add a lesson** dialog asks you to choose the type.

![The Add a lesson dialog with the Page and SCORM types](https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/assets/docs/lessons/add-a-lesson.png)

- **Page** creates a draft lesson called "Untitled lesson" and opens it in the lesson editor.
- **SCORM** opens the lesson form, where you enter a title and upload the package.

## The lesson editor

A page lesson opens in a full-screen editor. The lesson title is the large heading at the top; type over it to rename the lesson. The page goes below it.

![The full-screen lesson editor with lesson settings open](https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/assets/docs/lessons/lesson-editor.png)

The toolbar above the page formats text (paragraph style, bold, italic, code, links, lists and quotes). Its **Insert** button opens the list of blocks.

A page can hold about 128 KB of text and formatting. Uploaded files don't count. If a very long lesson stops saving, split it into two lessons.

### Add blocks

Type `/` on an empty line to open the insert menu, or select **Insert** in the toolbar. Keep typing to filter the list, use the arrow keys to move and press Enter to add a block.

![The insert menu, opened by typing a slash, showing the media blocks](https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/assets/docs/lessons/insert-menu.png)

| Group | Blocks |
| --- | --- |
| Text | Text, Heading 2, Heading 3, Heading 4, Bullet list, Numbered list, Quote, Code block, Divider, Table |
| Media | Image, Video, Audio, PDF, File, Embed |
| Layout | Callout, plus Warning, Tip, Success and Danger callouts |
| Interactive | Quiz, Live session |

Drag the handle beside a block to move it. Each block has a settings icon and a trash icon in its header.

### Media blocks

- **Image**: upload an image, pick one from your media library, or choose a photo from Unsplash. Add **Alt text** in the block's settings. Unsplash photos are not added to your media library.
- **Video**: upload a video, or link a YouTube or Vimeo video.
- **Audio**: upload an audio file.
- **PDF**: show a PDF document in the page.
- **File**: attach any file for learners to download.
- **Embed**: your own HTML, CSS and JavaScript, such as a form or an interactive widget. It runs in a sandboxed frame.

Each media block only takes files of its own kind: a Video block takes a video, a PDF block a PDF. Uploaded files are stored privately, so only people who can open the lesson can open them.

<Callout type="note" title="Embed and your plan">

The Embed block is not available during the free trial on hosted CourseLit. It shows greyed out in the insert menu as "Not available during the trial". It becomes available when you choose a paid plan. On a self-hosted install, Embed is always available. YouTube and Vimeo videos don't need Embed: use the Video block.

</Callout>

### Quiz

A page can hold one Quiz block. Learners must pass it before they can mark the lesson complete. See [Quizzes](/docs/products/quizzes).

### Live session

A **Live session** block schedules a video call you hold on Zoom, Google Meet, Microsoft Teams or any other service. CourseLit doesn't host the call: the block tells learners when it is and where to join.

Choose **Live session** under **Interactive** in the insert menu and fill in:

- **Starts at**: the date and time, in your own time zone. Learners see it in theirs. You can pick a past time, but once a session is over the block warns "This time has passed. Learners will see the session as ended."
- **Minutes**: how long the session runs, from 5 to 1,440. The default is 60.
- **Meeting link**: the https link learners use to join.

![A Live session block in the lesson editor](https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/assets/docs/lessons/live-session-block.png)

A lesson can't be published or made live until each Live session block has a start time and a link. A page can hold several sessions, so a day with two calls can be one lesson.

What learners see depends on the time:

| When | Learners see |
| --- | --- |
| Before the session | The date and time in their time zone, how long until it starts, and **Add to Google Calendar** and **Download calendar file** buttons. The calendar file works with Apple Calendar, Outlook and most other calendar apps. |
| From 15 minutes before the start until the end | A **Join** button that opens the meeting link, labelled with the service, such as "Join on Zoom". |
| After the end | "This session has ended." To share a recording, add a Video block to the lesson. |

![An upcoming live session with buttons to add it to a calendar](https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/assets/docs/lessons/live-session-upcoming.png)

![A live session that has opened, with a Join on Zoom button](https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/assets/docs/lessons/live-session-join.png)

Only enrolled learners get the meeting link. On a [free preview lesson](/docs/products/free-preview-lessons), visitors see when the session is and are asked to enroll to join.

![A live session on a free preview lesson, asking the visitor to enroll to get the link](https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/assets/docs/lessons/live-session-preview.png)

Learners can't mark the lesson complete until its session has started. When a page holds several sessions, they can mark it complete once the last one has started. Until then, **Mark complete** shows "You can mark this lesson complete once the live session starts."

CourseLit doesn't send reminder emails for sessions. Learners who add a session to their calendar get their calendar app's reminders, and you can send a reminder yourself with a broadcast.

### Lesson settings

The settings icon at the right of the top bar opens **Lesson settings**:

- **Section**: move the lesson to another section.
- **Free preview**: let visitors open the lesson from the sales page. See [Free preview lessons](/docs/products/free-preview-lessons).
- **Delete lesson**: delete it for good.

## Saving, drafts and publishing

The editor saves as you type. The top bar shows "Saving…" and then "Saved just now".

Page edits are saved as a draft, so learners never see a half-finished change. They keep reading the published page until you publish. While a live lesson has edits learners don't see yet, the top bar shows **Unpublished changes** next to **Live**.

| Button | What it does |
| --- | --- |
| **Publish changes** | Learners see the new page right away. |
| **Discard changes** | After you confirm "Discard your unpublished changes?", the page goes back to the version learners see. Discarded edits can't be recovered. |
| **Make live** | Makes a draft lesson visible to learners and publishes its page at the same time. |
| **Move to drafts** | Hides a live lesson from learners. Your unpublished edits are kept. |

**Publish changes** and **Discard changes** are only active when there are unpublished changes. Changes to the title, section and free preview apply right away and don't need publishing.

If something on the page blocks publishing, such as a quiz question with no correct option, a message above the page lists what to fix. You can keep editing and saving; the page just can't be published or made live until it's complete.

If someone else, or an AI assistant, changes the lesson while you have it open, the editor stops saving and asks you to **Reload**, so nobody's work is overwritten.

## What learners see

Learners open lessons in the course viewer. A page shows its blocks in order, styled with your school's theme. When they finish, they select **Mark complete**.

![A page lesson in the course viewer](https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/assets/docs/lessons/learner-lesson.png)

- A page with a quiz can be marked complete only after the learner passes the quiz. Otherwise they see "Pass the quiz to complete this lesson."
- A page with a [live session](#live-session) can be marked complete only after the session has started.
- A SCORM lesson can be marked complete only after the package reports that the learner completed or passed it.

Completing every live lesson finishes the course and, when [certificates](/docs/products/certificates) are on, issues the certificate.
