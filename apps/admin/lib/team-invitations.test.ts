import { describe, expect, it } from "bun:test";
import {
  invitationLoadError,
  invitationLoginPath,
  invitationNameDefault,
  invitationNameToSave,
  inviteAfterRevoke,
  isWrongAccountInvitation,
  teamInvitationLink,
  UNUSABLE_INVITATION_MESSAGE,
  WRONG_ACCOUNT_INVITATION_MESSAGE,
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
    expect(invitationLoadError(500, undefined)).toBe("Unable to load this invitation.");
    expect(invitationLoadError(400, "Bad input.")).toBe("Bad input.");
  });

  it("tells someone signed in as another account to switch (#1165)", () => {
    expect(invitationLoadError(403, "The requested action is not permitted.")).toBe(
      WRONG_ACCOUNT_INVITATION_MESSAGE,
    );
    expect(isWrongAccountInvitation(403)).toBe(true);
    expect(isWrongAccountInvitation(404)).toBe(false);
    expect(isWrongAccountInvitation(401)).toBe(false);
  });

  it("signs in and comes back to the same invitation", () => {
    expect(invitationLoginPath("tinv_1")).toBe(
      "/login?next=%2Fteam-invitations%2Ftinv_1",
    );
  });

  it("asks for a real name instead of the email's local part (#1166)", () => {
    expect(invitationNameDefault("maya", "maya@example.com")).toBe("");
    expect(invitationNameDefault("", "maya@example.com")).toBe("");
    expect(invitationNameDefault(null, "maya@example.com")).toBe("");
    expect(invitationNameDefault("Maya Patel", "maya@example.com")).toBe("Maya Patel");
  });

  it("saves the name only when it changed", () => {
    expect(invitationNameToSave("  Maya Patel ", "maya")).toBe("Maya Patel");
    expect(invitationNameToSave("Maya Patel", "Maya Patel")).toBeNull();
    expect(invitationNameToSave("   ", "maya")).toBeNull();
  });
});
