import type { DirectMessagePolicy } from "@courselit/api-contract/direct-messages";

/** The community's direct message settings, as `GET /communities/:id/messaging` returns them. */
export type CommunityMessagingSettings = {
  communityId: string;
  enabled: boolean;
  whoCanMessage: DirectMessagePolicy;
};

/** The choices for whom members may message, with what each means. */
export const WHO_CAN_MESSAGE_OPTIONS: ReadonlyArray<{
  value: DirectMessagePolicy;
  label: string;
}> = [
  { value: "everyone", label: "Everyone in the community" },
  { value: "team", label: "Only your team" },
];

/** The notice after a change to the direct message settings. */
export function messagingSavedNotice(
  change: Partial<Pick<CommunityMessagingSettings, "enabled" | "whoCanMessage">>,
): string {
  if (change.enabled === true)
    return "Direct messages are on. Members can now message each other.";
  if (change.enabled === false) {
    return "Direct messages are off. Members can no longer read or send them.";
  }
  return change.whoCanMessage === "team"
    ? "Members can now message only your team."
    : "Members can now message anyone in the community.";
}
