"use client";

import {
  COMMUNITY_PROFILE_FIELDS_MAX,
  COMMUNITY_PROFILE_FIELD_OPTIONS_MAX,
} from "@courselit/api-contract/member-profile";
import { ChevronDown, ChevronUp, Plus, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useUnsavedChangesWarning } from "@/components/mails/unsaved-changes";
import { Button } from "@/components/ui/codelit/button";
import { Input } from "@/components/ui/codelit/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/codelit/select";
import { Switch } from "@/components/ui/codelit/switch";
import {
  type CommunityDirectorySettings,
  emptyProfileFieldDraft,
  moveProfileField,
  PROFILE_FIELD_LABEL_MAX,
  PROFILE_FIELD_OPTION_MAX,
  type ProfileFieldDraft,
  profileFieldDrafts,
  profileFieldsDirty,
  profileFieldsPayload,
  validateProfileFields,
} from "@/lib/community-directory";
import { CourseLitLoadingIcon } from "@/components/loading";
import {
  CommunityCard,
  type CommunityRequest,
  errorMessage,
  SaveRow,
} from "./community-shared";

type SwitchKey = "enabled" | "membersCanFilterByPlan";

/**
 * The member directory card on the community's Details tab: who shows up, who
 * may filter by plan, and the extra fields members can fill in on their
 * profile.
 */
export function CommunityDirectorySettingsCard({
  communityId,
  request,
  setNotice,
}: {
  communityId: string;
  request: CommunityRequest;
  setNotice: (value: string | null) => void;
}) {
  const path = `/api/v1/communities/${encodeURIComponent(communityId)}/directory`;
  const [settings, setSettings] = useState<CommunityDirectorySettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<ProfileFieldDraft[]>([]);
  const [saving, setSaving] = useState<SwitchKey | "fields" | null>(null);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    let active = true;
    setLoadError(null);
    void request<CommunityDirectorySettings>(path)
      .then((body) => {
        if (!active) return;
        setSettings(body);
        setDrafts(profileFieldDrafts(body.profileFields));
      })
      .catch((caught) => {
        if (active)
          setLoadError(errorMessage(caught, "Unable to load the member directory."));
      });
    return () => {
      active = false;
    };
  }, [path, request]);

  const dirty = settings ? profileFieldsDirty(settings.profileFields, drafts) : false;
  useUnsavedChangesWarning(dirty, saveFields);
  const validation = validateProfileFields(drafts);

  async function save(
    key: NonNullable<typeof saving>,
    body: Record<string, unknown>,
    done: string,
  ) {
    if (saving) return null;
    setSaving(key);
    try {
      const updated = await request<CommunityDirectorySettings>(path, {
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

  function changeSwitch(key: SwitchKey, value: boolean) {
    const messages: Record<SwitchKey, [string, string]> = {
      enabled: ["The member directory is on.", "The member directory is off."],
      membersCanFilterByPlan: [
        "Members can filter the directory by plan.",
        "Only your team can filter the directory by plan.",
      ],
    };
    void save(key, { [key]: value }, messages[key][value ? 0 : 1]);
  }

  async function saveFields() {
    if (!validation.valid) {
      setShowErrors(true);
      return false;
    }
    const updated = await save(
      "fields",
      { profileFields: profileFieldsPayload(drafts) },
      "Profile fields saved.",
    );
    if (updated) {
      setDrafts(profileFieldDrafts(updated.profileFields));
      setShowErrors(false);
    }
    return updated !== null;
  }

  function discardFields() {
    if (!settings) return;
    setDrafts(profileFieldDrafts(settings.profileFields));
    setShowErrors(false);
  }

  function updateDraft(key: string, change: Partial<ProfileFieldDraft>) {
    setDrafts((current) =>
      current.map((draft) => {
        if (draft.key !== key) return draft;
        const next = { ...draft, ...change };
        // A new choice field starts with one empty choice to type into.
        if (change.type === "select" && next.options.length === 0) next.options = [""];
        return next;
      }),
    );
  }

  if (loadError) {
    return (
      <CommunityCard title="Member directory">
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      </CommunityCard>
    );
  }
  if (!settings) {
    return (
      <CommunityCard title="Member directory">
        <div className="flex justify-center py-4">
          <CourseLitLoadingIcon size={16} />
        </div>
      </CommunityCard>
    );
  }

  return (
    <CommunityCard
      title="Member directory"
      description="A page where members can find each other and see their profiles."
    >
      <SwitchRow
        id="community-directory-enabled"
        label="Turn on the member directory"
        description="Members only appear if they choose to be listed. Your team appears whenever it is on. Email addresses are never shown."
        checked={settings.enabled}
        disabled={saving === "enabled"}
        onChange={(value) => changeSwitch("enabled", value)}
      />
      <SwitchRow
        id="community-directory-plan-filter"
        label="Let members filter by plan"
        description="A plan can reveal what someone pays. Your team can always filter by plan."
        checked={settings.membersCanFilterByPlan}
        disabled={saving === "membersCanFilterByPlan"}
        onChange={(value) => changeSwitch("membersCanFilterByPlan", value)}
      />
      <div className="space-y-3 border-t pt-4">
        <div>
          <p className="text-sm font-medium">Profile fields</p>
          <p className="text-sm text-muted-foreground">
            Extra questions members can answer on their profile, like their role or what
            they&apos;re working on. Answers are optional and show on profiles. Removing
            a field also removes everyone&apos;s answers to it.
          </p>
        </div>
        {drafts.length === 0 ? (
          <p className="rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">
            No profile fields yet. Members show their name, headline, location, bio and
            links.
          </p>
        ) : (
          <ol className="space-y-3">
            {drafts.map((draft, index) => (
              <ProfileFieldEditor
                key={draft.key}
                draft={draft}
                index={index}
                count={drafts.length}
                errors={showErrors ? validation.fields[draft.key] : undefined}
                disabled={saving === "fields"}
                onChange={(change) => updateDraft(draft.key, change)}
                onMove={(offset) =>
                  setDrafts((current) => moveProfileField(current, index, offset))
                }
                onRemove={() =>
                  setDrafts((current) =>
                    current.filter((item) => item.key !== draft.key),
                  )
                }
              />
            ))}
          </ol>
        )}
        {validation.list ? (
          <p role="alert" className="text-sm text-destructive">
            {validation.list}
          </p>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={
            saving === "fields" || drafts.length >= COMMUNITY_PROFILE_FIELDS_MAX
          }
          onClick={() => setDrafts((current) => [...current, emptyProfileFieldDraft()])}
        >
          <Plus /> Add field
        </Button>
        {drafts.length >= COMMUNITY_PROFILE_FIELDS_MAX ? (
          <p className="text-xs text-muted-foreground">
            You can have up to {COMMUNITY_PROFILE_FIELDS_MAX} profile fields.
          </p>
        ) : null}
        <SaveRow
          dirty={dirty}
          saving={saving === "fields"}
          canSave={!showErrors || validation.valid}
          label="Save fields"
          onDiscard={discardFields}
          onSave={() => void saveFields()}
        />
      </div>
    </CommunityCard>
  );
}

function SwitchRow({
  id,
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
        <p id={`${id}-description`} className="mt-0.5 text-sm text-muted-foreground">
          {description}
        </p>
      </div>
      <Switch
        id={id}
        className="mt-0.5"
        checked={checked}
        disabled={disabled}
        aria-describedby={`${id}-description`}
        onCheckedChange={onChange}
      />
    </div>
  );
}

function ProfileFieldEditor({
  draft,
  index,
  count,
  errors,
  disabled,
  onChange,
  onMove,
  onRemove,
}: {
  draft: ProfileFieldDraft;
  index: number;
  count: number;
  errors?: { label?: string; options?: string };
  disabled: boolean;
  onChange: (change: Partial<ProfileFieldDraft>) => void;
  onMove: (offset: -1 | 1) => void;
  onRemove: () => void;
}) {
  const name = draft.label.trim() || `field ${index + 1}`;
  const labelId = `profile-field-${draft.key}-label`;
  return (
    <li className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-start gap-2">
        <div className="field min-w-0 flex-1">
          <label htmlFor={labelId}>Field name</label>
          <Input
            id={labelId}
            value={draft.label}
            maxLength={PROFILE_FIELD_LABEL_MAX}
            disabled={disabled}
            placeholder="What do you do?"
            aria-invalid={errors?.label ? true : undefined}
            onChange={(event) => onChange({ label: event.target.value })}
          />
          {errors?.label ? (
            <p className="text-xs text-destructive">{errors.label}</p>
          ) : null}
        </div>
        <div className="field w-40">
          <span className="font-medium">Answer</span>
          <Select
            value={draft.type}
            disabled={disabled}
            onValueChange={(value) =>
              onChange({ type: value as ProfileFieldDraft["type"] })
            }
          >
            <SelectTrigger aria-label={`Answer type for ${name}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="text">Text</SelectItem>
              <SelectItem value="select">Single choice</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex gap-1 self-end pb-0.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled || index === 0}
            aria-label={`Move ${name} up`}
            onClick={() => onMove(-1)}
          >
            <ChevronUp className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled || index === count - 1}
            aria-label={`Move ${name} down`}
            onClick={() => onMove(1)}
          >
            <ChevronDown className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            aria-label={`Remove ${name}`}
            onClick={onRemove}
          >
            <Trash2 className="size-4 text-destructive" />
          </Button>
        </div>
      </div>
      {draft.type === "select" ? (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Choices</p>
          {draft.options.map((option, optionIndex) => (
            <div key={optionIndex} className="flex items-center gap-2">
              <Input
                value={option}
                maxLength={PROFILE_FIELD_OPTION_MAX}
                disabled={disabled}
                placeholder={`Choice ${optionIndex + 1}`}
                aria-label={`Choice ${optionIndex + 1} for ${name}`}
                onChange={(event) =>
                  onChange({
                    options: draft.options.map((item, i) =>
                      i === optionIndex ? event.target.value : item,
                    ),
                  })
                }
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled || draft.options.length <= 1}
                aria-label={`Remove choice ${optionIndex + 1} for ${name}`}
                onClick={() =>
                  onChange({
                    options: draft.options.filter((_, i) => i !== optionIndex),
                  })
                }
              >
                <X className="size-4" />
              </Button>
            </div>
          ))}
          {errors?.options ? (
            <p className="text-xs text-destructive">{errors.options}</p>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={
              disabled || draft.options.length >= COMMUNITY_PROFILE_FIELD_OPTIONS_MAX
            }
            onClick={() => onChange({ options: [...draft.options, ""] })}
          >
            <Plus /> Add choice
          </Button>
        </div>
      ) : null}
    </li>
  );
}
