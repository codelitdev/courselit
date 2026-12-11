/**
 * The community member directory's settings: the two switches save the moment
 * they change, and the profile fields editor has its own Save. Validation here
 * mirrors `updateCommunityDirectorySettingsBodySchema` so mistakes show next to
 * the field instead of as a failed save.
 */
import type { CommunityProfileField, ProfileLink } from "@courselit/api-contract";
import {
  COMMUNITY_PROFILE_FIELD_OPTIONS_MAX,
  COMMUNITY_PROFILE_FIELDS_MAX,
} from "@courselit/api-contract/member-profile";

export const PROFILE_FIELD_LABEL_MAX = 80;
export const PROFILE_FIELD_OPTION_MAX = 80;

export type CommunityDirectorySettings = {
  communityId: string;
  enabled: boolean;
  membersCanFilterByPlan: boolean;
  profileFields: CommunityProfileField[];
};

/** A profile field being edited. `key` is local; `id` is the saved field's. */
export type ProfileFieldDraft = {
  key: string;
  id?: string;
  label: string;
  type: CommunityProfileField["type"];
  options: string[];
};

export type ProfileFieldErrors = { label?: string; options?: string };

export type ProfileFieldsValidation = {
  /** Problems with one field, by its draft key. */
  fields: Record<string, ProfileFieldErrors>;
  /** A problem with the list as a whole. */
  list?: string;
  valid: boolean;
};

export type ProfileFieldInput = {
  id?: string;
  label: string;
  type: CommunityProfileField["type"];
  options: string[];
};

let draftCounter = 0;
export function newProfileFieldKey() {
  draftCounter += 1;
  return `new-${draftCounter}`;
}

export function profileFieldDrafts(
  fields: CommunityProfileField[],
): ProfileFieldDraft[] {
  return fields.map((field) => ({
    key: field.id,
    id: field.id,
    label: field.label,
    type: field.type,
    options: field.type === "select" ? [...field.options] : [],
  }));
}

export function emptyProfileFieldDraft(): ProfileFieldDraft {
  return { key: newProfileFieldKey(), label: "", type: "text", options: [] };
}

/** The options a choice field saves: trimmed, blank rows left out. */
function savedOptions(draft: ProfileFieldDraft) {
  if (draft.type !== "select") return [];
  return draft.options.map((option) => option.trim()).filter(Boolean);
}

export function validateProfileFields(
  drafts: ProfileFieldDraft[],
): ProfileFieldsValidation {
  const fields: Record<string, ProfileFieldErrors> = {};
  const seenLabels = new Set<string>();
  for (const draft of drafts) {
    const errors: ProfileFieldErrors = {};
    const label = draft.label.trim();
    if (!label) errors.label = "Give the field a name.";
    else if (label.length > PROFILE_FIELD_LABEL_MAX) {
      errors.label = `Keep the name under ${PROFILE_FIELD_LABEL_MAX} characters.`;
    } else if (seenLabels.has(label.toLowerCase())) {
      errors.label = "Another field has this name.";
    }
    if (label) seenLabels.add(label.toLowerCase());

    if (draft.type === "select") {
      const options = savedOptions(draft);
      const lower = options.map((option) => option.toLowerCase());
      if (options.length === 0) errors.options = "Add at least one choice.";
      else if (options.length > COMMUNITY_PROFILE_FIELD_OPTIONS_MAX) {
        errors.options = `A field can have up to ${COMMUNITY_PROFILE_FIELD_OPTIONS_MAX} choices.`;
      } else if (options.some((option) => option.length > PROFILE_FIELD_OPTION_MAX)) {
        errors.options = `Keep each choice under ${PROFILE_FIELD_OPTION_MAX} characters.`;
      } else if (new Set(lower).size !== lower.length) {
        errors.options = "Each choice must be different.";
      }
    }
    if (errors.label || errors.options) fields[draft.key] = errors;
  }
  const list =
    drafts.length > COMMUNITY_PROFILE_FIELDS_MAX
      ? `A community can have up to ${COMMUNITY_PROFILE_FIELDS_MAX} profile fields.`
      : undefined;
  return { fields, list, valid: !list && Object.keys(fields).length === 0 };
}

/** The `profileFields` a save sends: the whole list, saved fields keep their id. */
export function profileFieldsPayload(drafts: ProfileFieldDraft[]): ProfileFieldInput[] {
  return drafts.map((draft) => ({
    ...(draft.id ? { id: draft.id } : {}),
    label: draft.label.trim(),
    type: draft.type,
    options: savedOptions(draft),
  }));
}

export function profileFieldsDirty(
  saved: CommunityProfileField[],
  drafts: ProfileFieldDraft[],
): boolean {
  const current = profileFieldsPayload(drafts);
  if (current.length !== saved.length) return true;
  return current.some((field, index) => {
    const original = saved[index]!;
    return (
      field.id !== original.id ||
      field.label !== original.label ||
      field.type !== original.type ||
      field.options.length !== original.options.length ||
      field.options.some((option, i) => option !== original.options[i])
    );
  });
}

export function moveProfileField(
  drafts: ProfileFieldDraft[],
  index: number,
  offset: -1 | 1,
): ProfileFieldDraft[] {
  const target = index + offset;
  if (target < 0 || target >= drafts.length) return drafts;
  const next = [...drafts];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

/** A member's community profile, as the member list shows it. */
export type AdminCommunityMemberProfile = {
  headline: string;
  location: string;
  bio: string;
  links: ProfileLink[];
  showInDirectory: boolean;
  customFields: Array<{ id: string; label: string; value: string }>;
};

/** Whether the member filled in anything worth opening their profile for. */
export function memberProfileHasDetails(
  profile: AdminCommunityMemberProfile | null | undefined,
): profile is AdminCommunityMemberProfile {
  if (!profile) return false;
  return Boolean(
    profile.headline.trim() ||
      profile.location.trim() ||
      profile.bio.trim() ||
      profile.links.length ||
      profile.customFields.some((field) => field.value.trim()),
  );
}

/** Only http(s) links are linked; anything else shows as text. */
export function safeProfileLinkHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}
