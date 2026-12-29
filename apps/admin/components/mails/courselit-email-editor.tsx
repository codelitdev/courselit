"use client";

import { marketingPreviewContext } from "@sendlit/email-blocks/footer";
import { type Email, EmailEditor } from "@sendlit/email-editor";
import {
  Columns,
  Conditional,
  HtmlSnippet,
  Image,
  Link,
  Separator,
  Social,
  Spacer,
  Text,
} from "@sendlit/email-editor/blocks";
import { useEffect, useState } from "react";
import {
  EmailImageSchoolContext,
  EmailImageUploader,
} from "@/components/mails/email-image-uploader";
import { MARKETING_EMAIL_BLOCKS, MARKETING_VARIABLES } from "@/lib/email-editor-blocks";

type SchoolItem = { id?: string; name?: string; selected?: boolean };
type SchoolsBody = { items?: SchoolItem[] } | null;

/** The selected school from `/api/v1/schools`, or the first school. */
function selectedSchool(body: SchoolsBody): SchoolItem | undefined {
  return body?.items?.find((item) => item.selected) ?? body?.items?.[0];
}

/** The image block, opening the media dialog instead of asking for an address. */
const UploadableImage = Image.configure({ uploader: EmailImageUploader });
const MARKETING_EDITOR_BLOCKS = MARKETING_EMAIL_BLOCKS.map((block) =>
  block === Image ? UploadableImage : block,
);
/** Every block the editor has, for emails without the managed footer. */
const EDITOR_BLOCKS = [
  Text,
  Link,
  UploadableImage,
  Separator,
  Spacer,
  Columns,
  Social,
  HtmlSnippet,
  Conditional,
];

/** The selected school's name from `/api/v1/schools`, or the first school's. */
export function selectedSchoolName(body: SchoolsBody): string | undefined {
  return selectedSchool(body)?.name?.trim() || undefined;
}

/** The selected school: its library holds the images, and its name is the
 * sender in inbox previews. */
function useSelectedSchool(): { id?: string; name?: string } {
  const [school, setSchool] = useState<{ id?: string; name?: string }>({});
  useEffect(() => {
    let active = true;
    void fetch("/api/v1/schools", { credentials: "include", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: SchoolsBody) => {
        if (!active) return;
        setSchool({ id: selectedSchool(body)?.id, name: selectedSchoolName(body) });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return school;
}

/**
 * The email editor every admin screen uses. The subject, merge tags and the
 * "before you send" checks live inside the editor, so screens only add their
 * own actions (save, send, schedule) around it.
 *
 * `marketing` emails get the managed footer (address and unsubscribe) and the
 * subscriber merge tags. Course emails go out as written, with neither.
 */
export function CourseLitEmailEditor({
  email,
  onChange,
  subject,
  onSubjectChange,
  marketing = true,
  viewInBrowser,
}: {
  email: Email;
  onChange: (email: Email) => void;
  /** Omit both to leave the subject to the screen, e.g. for templates. */
  subject?: string;
  onSubjectChange?: (subject: string) => void;
  marketing?: boolean;
  /** The broadcast's or sequence's setting; off hides the footer link. */
  viewInBrowser?: boolean;
}) {
  const school = useSelectedSchool();
  const editor = (
    <EmailEditor
      email={email}
      onChange={onChange}
      subject={subject}
      onSubjectChange={onSubjectChange}
      senderName={school.name}
      {...(marketing
        ? {
            blocks: MARKETING_EDITOR_BLOCKS,
            renderContext: marketingPreviewContext({ viewInBrowser }),
            variables: MARKETING_VARIABLES,
          }
        : { blocks: EDITOR_BLOCKS })}
    />
  );
  return (
    <EmailImageSchoolContext.Provider value={school.id}>
      {editor}
    </EmailImageSchoolContext.Provider>
  );
}
