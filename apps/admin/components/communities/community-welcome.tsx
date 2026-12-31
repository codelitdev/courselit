"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CourseLitLoadingIcon } from "@/components/loading";
import { useUnsavedChangesWarning } from "@/components/mails/unsaved-changes";
import { Switch } from "@/components/ui/codelit/switch";
import { Textarea } from "@/components/ui/codelit/textarea";
import {
  COMMUNITY_WELCOME_MESSAGE_MAX,
  type CommunityWelcomeSettings,
  welcomeMessageDirty,
  welcomeMessageSavedNotice,
} from "@/lib/community-welcome";
import {
  CommunityCard,
  type CommunityRequest,
  errorMessage,
  SaveRow,
} from "./community-shared";

/**
 * The "Welcome new members" card on the community's Details tab: the message
 * new members are emailed when they join and see once on Home, and the
 * getting-started checklist switch.
 */
export function CommunityWelcomeSettingsCard({
  communityId,
  request,
  setNotice,
}: {
  communityId: string;
  request: CommunityRequest;
  setNotice: (value: string | null) => void;
}) {
  const path = `/api/v1/communities/${encodeURIComponent(communityId)}/welcome`;
  const [settings, setSettings] = useState<CommunityWelcomeSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState<"message" | "checklist" | null>(null);

  useEffect(() => {
    let active = true;
    setLoadError(null);
    void request<CommunityWelcomeSettings>(path)
      .then((body) => {
        if (!active) return;
        setSettings(body);
        setMessage(body.message);
      })
      .catch((caught) => {
        if (active)
          setLoadError(errorMessage(caught, "Unable to load the welcome settings."));
      });
    return () => {
      active = false;
    };
  }, [path, request]);

  const dirty = settings ? welcomeMessageDirty(settings.message, message) : false;
  useUnsavedChangesWarning(dirty, saveMessage);

  async function save(
    key: NonNullable<typeof saving>,
    body: Partial<Pick<CommunityWelcomeSettings, "message" | "checklistEnabled">>,
    done: string,
  ) {
    if (saving) return null;
    setSaving(key);
    try {
      const updated = await request<CommunityWelcomeSettings>(path, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setSettings(updated);
      setNotice(done);
      return updated;
    } catch (caught) {
      toast.error(errorMessage(caught, "Unable to save the change."));
      return null;
    } finally {
      setSaving(null);
    }
  }

  async function saveMessage() {
    if (!dirty) return false;
    const updated = await save(
      "message",
      { message },
      welcomeMessageSavedNotice(message),
    );
    if (updated) setMessage(updated.message);
    return updated !== null;
  }

  if (loadError) {
    return (
      <CommunityCard title="Welcome new members">
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      </CommunityCard>
    );
  }
  if (!settings) {
    return (
      <CommunityCard title="Welcome new members">
        <div className="flex justify-center py-4">
          <CourseLitLoadingIcon size={16} />
        </div>
      </CommunityCard>
    );
  }

  return (
    <CommunityCard
      title="Welcome new members"
      description="Greet people as they join, and point them at their first steps."
    >
      <div className="field">
        <label htmlFor="community-welcome-message" className="font-medium">
          Welcome message
        </label>
        <Textarea
          id="community-welcome-message"
          value={message}
          maxLength={COMMUNITY_WELCOME_MESSAGE_MAX}
          disabled={saving === "message"}
          onChange={(event) => setMessage(event.target.value)}
          placeholder={
            "Welcome in! Start with the pinned post in General, then introduce yourself."
          }
          className="min-h-28"
          aria-describedby="community-welcome-message-help"
        />
        <p
          id="community-welcome-message-help"
          className="text-xs text-muted-foreground"
        >
          Emailed to each new member when they join, from your school, and shown once on
          Home the first time they visit. Leave a blank line between paragraphs. Leave
          it empty to send nothing. Pin a &quot;Start here&quot; post in a space to keep
          it on top of that space. During a trial, or without a plan, links are left out
          of the email; members still see them on Home.
        </p>
        <SaveRow
          dirty={dirty}
          saving={saving === "message"}
          label="Save message"
          onDiscard={() => setMessage(settings.message)}
          onSave={() => void saveMessage()}
        />
      </div>
      <div className="flex items-start justify-between gap-4 border-t pt-4">
        <div className="min-w-0">
          <label
            htmlFor="community-onboarding-checklist"
            className="text-sm font-medium"
          >
            Show a getting-started checklist
          </label>
          <p
            id="community-onboarding-checklist-description"
            className="mt-0.5 text-sm text-muted-foreground"
          >
            New members see three steps on Home: complete their profile, introduce
            themselves in a post, and leave a first comment. They can dismiss it. When
            it is off, they still get a reminder to fill in their profile.
          </p>
        </div>
        <Switch
          id="community-onboarding-checklist"
          className="mt-0.5"
          checked={settings.checklistEnabled}
          disabled={saving === "checklist"}
          aria-describedby="community-onboarding-checklist-description"
          onCheckedChange={(value) =>
            void save(
              "checklist",
              { checklistEnabled: value },
              value
                ? "New members will see the getting-started checklist."
                : "The getting-started checklist is off.",
            )
          }
        />
      </div>
    </CommunityCard>
  );
}
