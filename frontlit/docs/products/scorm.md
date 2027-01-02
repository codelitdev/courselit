---
title: SCORM lessons
description: Add a SCORM 1.2 or 2004 package to a course as a lesson and learn how learners launch it.
nav_order: 70
---

A **SCORM** lesson delivers a package created in a SCORM authoring tool, such as an interactive module. CourseLit stores the package privately and remembers each learner's progress inside it.

## Plan

SCORM lessons come with the Business plan, including its free trial. On a plan without them, such as Pro, the **SCORM** choice is disabled in the **Add a lesson** dialog. It carries a **Business** tag and the note "SCORM lessons come with the Business plan."

SCORM lessons you already added keep playing. If you try to replace a package, you see "This lesson keeps playing. Replacing its package needs the Business plan." See [Billing and plan](/docs/settings/billing-and-plan).

## Before you begin

- Export your content as a SCORM 1.2 or SCORM 2004 package in ZIP format.
- Keep the package under 300 MB.
- Export the course as a single activity. When a package has several, learners can open only the first.
- Turn on completion reporting in your authoring tool, for example "completed" after the last slide or "passed" after a quiz. Learners can't finish the lesson without it.
- The package must contain an `imsmanifest.xml` file with an entry point (a launch file) listed in it.
- Upload only packages you trust. A package runs its own code in the browser of every learner who opens it, on your school's site.

## Add a SCORM lesson

<Steps>

<Step>

### Create the lesson

On the **Content** tab, select **Add lesson** in a section, choose **SCORM** in the **Add a lesson** dialog, enter a **Title** and select **Save draft**. Under **SCORM package**, you see "Save the lesson first, then upload its SCORM package." CourseLit reopens the lesson after saving.

</Step>

<Step>

### Upload the package

Under **SCORM package**, select **Upload SCORM package** and choose your ZIP file in the dialog **Select SCORM package**. CourseLit checks the package and shows its title, version and file count, for example "Version 1.2 · 42 files". The lesson can go live once its package is uploaded.

If the package has more than one activity, you see a warning with their number. You can still use the package, but learners can only open the first activity. Export the course as a single activity, or add a SCORM lesson for each one.

</Step>

<Step>

### Replace it if needed

Select **Replace package** to upload a different one.

</Step>

</Steps>

## If the upload fails

CourseLit tells you why the package was rejected:

| Message | What to do |
| --- | --- |
| Invalid SCORM package: imsmanifest.xml not found | Re-export the package and make sure the manifest sits at the top level of the ZIP. |
| Invalid SCORM package: no entry point found in the manifest | Check that your authoring tool listed a launch file. |
| Invalid SCORM package: Entry point followed by the file name and "not found" | The launch file named in the manifest is missing from the ZIP. |
| Invalid SCORM package: the selected media is not a ZIP package | Choose a ZIP file. |
| SCORM package exceeds the maximum allowed size (300MB) | Reduce the package size. |

## What learners see

Learners see a **Enter SCORM content** button that opens the activity in a separate window. CourseLit saves their progress in the package, so they can leave and return.

**Mark complete** works once the package reports that the learner finished:

| Package | What it must report |
| --- | --- |
| SCORM 1.2 | A lesson status of "completed" or "passed" |
| SCORM 2004 | A success status of "passed", or a completion status of "completed" without a success status of "failed" |

Opening the package or saving progress in it isn't enough, and neither is a failed test. Until then, learners see "The SCORM activity hasn't reported that you finished it. Complete it, and pass its test if it has one, then try again." They can go back in and continue or retake the test, if the package allows it.

A SCORM 1.2 package that closes its session without ever setting a status counts as completed, as the SCORM 1.2 standard says. If the package says on closing that the learner will come back later, the lesson stays unfinished.

A lesson that a learner already completed stays completed, whatever the package reports later.

SCORM lessons count like any other lesson towards finishing a course. See [Certificates](/docs/products/certificates).

## Before you sell a SCORM course

Test your package as a learner before you sell the course. [Invite yourself](/docs/products/customers) with a second email address and work through the lesson to the end. Check that **Mark complete** is refused when you leave early and works when you finish.
