import { describe, expect, it } from "bun:test";
import {
  invitationLoadError,
  inviteAfterRevoke,
  teamInvitationLink,
  UNUSABLE_INVITATION_MESSAGE,
} from "./team-invitations";

describe("team invitations", () => {
  it("links to the invitation with its token in the fragment", () => {
    expect(teamInvitationLink("https://admin.example.com", "tinv_1", "a/b")).toBe(
      "https://admin.example.com/team-invitations/tinv_1#token=a%2Fb",
    );
  });

  it("drops the ready card only when its own invitation is revoked", () => {
    const card = { invitationId: "tinv_1", email: "a@example.com", link: "x" };
    expect(inviteAfterRevoke(card, "tinv_1")).toBeNull();
    expect(inviteAfterRevoke(card, "tinv_2")).toBe(card);
    expect(inviteAfterRevoke(null, "tinv_1")).toBeNull();
  });

  it("explains a revoked or expired link instead of a generic error", () => {
    expect(invitationLoadError(404, "The requested resource was not found.")).toBe(
      UNUSABLE_INVITATION_MESSAGE,
    );
    expect(invitationLoadError(403, "Verify your email first.")).toBe(
      "Verify your email first.",
    );
    expect(invitationLoadError(500, undefined)).toBe("Unable to load this invitation.");
  });
});
