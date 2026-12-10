import { COMMUNITY_WELCOME_MESSAGE_MAX } from "@courselit/api-contract/community-welcome";

/** The community's welcome flow settings, as `GET /communities/:id/welcome` returns them. */
export type CommunityWelcomeSettings = {
  communityId: string;
  message: string;
  checklistEnabled: boolean;
};

export { COMMUNITY_WELCOME_MESSAGE_MAX };

/**
 * Whether the draft welcome message differs from the saved one. The API
 * trims what it saves, so surrounding whitespace alone isn't a change.
 */
export function welcomeMessageDirty(saved: string, draft: string): boolean {
  return saved.trim() !== draft.trim();
}

/** The saved-message notice for the owner, which depends on whether one is set. */
export function welcomeMessageSavedNotice(message: string): string {
  return message.trim()
    ? "Welcome message saved. New members will get it."
    : "Welcome message removed. New members won't get one.";
}
