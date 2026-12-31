import { assertPickedImagesExist } from "./email-library-images";

/** A broadcast's subject is stored as its title, which holds this much. */
export const BROADCAST_SUBJECT_MAX = 200;

async function patch(
  schoolFetch: (path: string, init?: RequestInit) => Promise<Response>,
  path: string,
  body: unknown,
  fallback: string,
): Promise<void> {
  const response = await schoolFetch(path, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.ok) return;
  const error = (await response.json().catch(() => null)) as {
    details?: { reason?: string };
    message?: string;
  } | null;
  throw new Error(error?.details?.reason || error?.message || fallback);
}

/**
 * Saves what the full-screen editor holds, and throws with the reason when any
 * part of it wasn't saved. A broadcast goes out with its title as the subject,
 * so the title is always saved too: comparing it with the one the page loaded
 * could skip a save that matters.
 */
export async function saveEmailContent(
  schoolFetch: (path: string, init?: RequestInit) => Promise<Response>,
  email: {
    type: "broadcast" | "sequence";
    sequenceId: string;
    emailId: string;
    subject: string;
    content: unknown;
  },
): Promise<void> {
  const broadcast = email.type === "broadcast";
  if (broadcast && email.subject.length > BROADCAST_SUBJECT_MAX) {
    throw new Error(`Keep the subject to ${BROADCAST_SUBJECT_MAX} characters or fewer.`);
  }
  await assertPickedImagesExist(schoolFetch, email.content);
  const sequencePath = `/api/v1/school/mails/sequences/${encodeURIComponent(email.sequenceId)}`;
  await patch(
    schoolFetch,
    `${sequencePath}/emails/${encodeURIComponent(email.emailId)}`,
    {
      subject: email.subject,
      content: email.content,
      ...(broadcast ? { published: true } : {}),
    },
    "Failed to save email content.",
  );
  if (broadcast) {
    await patch(
      schoolFetch,
      sequencePath,
      { title: email.subject },
      "The content is saved, but the subject isn't. Try again.",
    );
  }
}
