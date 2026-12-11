"use client";

import type { DirectMessagePolicy } from "@courselit/api-contract/direct-messages";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CourseLitLoadingIcon } from "@/components/loading";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import { Switch } from "@/components/ui/codelit/switch";
import {
  type CommunityMessagingSettings,
  messagingSavedNotice,
  WHO_CAN_MESSAGE_OPTIONS,
} from "@/lib/community-messaging";
import { CommunityCard, type CommunityRequest, errorMessage } from "./community-shared";

/**
 * The "Direct messages" card on the community's Details tab: whether members
 * can message each other privately, and whom they may message.
 */
export function CommunityMessagingSettingsCard({
  communityId,
  request,
  setNotice,
}: {
  communityId: string;
  request: CommunityRequest;
  setNotice: (value: string | null) => void;
}) {
  const path = `/api/v1/communities/${encodeURIComponent(communityId)}/messaging`;
  const [settings, setSettings] = useState<CommunityMessagingSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    setLoadError(null);
    void request<CommunityMessagingSettings>(path)
      .then((body) => {
        if (active) setSettings(body);
      })
      .catch((caught) => {
        if (active) {
          setLoadError(
            errorMessage(caught, "Unable to load the direct message settings."),
          );
        }
      });
    return () => {
      active = false;
    };
  }, [path, request]);

  async function save(
    change: Partial<Pick<CommunityMessagingSettings, "enabled" | "whoCanMessage">>,
  ) {
    if (saving) return;
    setSaving(true);
    try {
      const updated = await request<CommunityMessagingSettings>(path, {
        method: "PATCH",
        body: JSON.stringify(change),
      });
      setSettings(updated);
      setNotice(messagingSavedNotice(change));
    } catch (caught) {
      toast.error(errorMessage(caught, "Unable to save the change."));
    } finally {
      setSaving(false);
    }
  }

  const title = "Direct messages";
  if (loadError) {
    return (
      <CommunityCard title={title}>
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      </CommunityCard>
    );
  }
  if (!settings) {
    return (
      <CommunityCard title={title}>
        <div className="flex justify-center py-4">
          <CourseLitLoadingIcon size={16} />
        </div>
      </CommunityCard>
    );
  }

  return (
    <CommunityCard
      title={title}
      description="Let members talk one to one, privately, from their dashboard."
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <label htmlFor="community-direct-messages" className="text-sm font-medium">
            Allow direct messages
          </label>
          <p
            id="community-direct-messages-description"
            className="mt-0.5 text-sm text-muted-foreground"
          >
            Only the two people in a conversation can read it. Your team sees a message
            only when a member reports it, under Reports. Members can block each other,
            and banned or muted members can&apos;t send messages.
          </p>
        </div>
        <Switch
          id="community-direct-messages"
          className="mt-0.5"
          checked={settings.enabled}
          disabled={saving}
          aria-describedby="community-direct-messages-description"
          onCheckedChange={(value) => void save({ enabled: value })}
        />
      </div>
      {settings.enabled ? (
        <div className="field border-t pt-4">
          <label htmlFor="community-who-can-message" className="text-sm font-medium">
            Members can message
          </label>
          <Select
            value={settings.whoCanMessage}
            disabled={saving}
            onValueChange={(value) =>
              void save({ whoCanMessage: value as DirectMessagePolicy })
            }
          >
            <SelectTrigger
              id="community-who-can-message"
              aria-describedby="community-who-can-message-help"
              className="max-w-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {WHO_CAN_MESSAGE_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p
            id="community-who-can-message-help"
            className="text-xs text-muted-foreground"
          >
            Your team can always message any member, and members can always write to
            your team. With everyone, members can start a conversation with anyone who
            shows in the member directory.
          </p>
        </div>
      ) : null}
    </CommunityCard>
  );
}
