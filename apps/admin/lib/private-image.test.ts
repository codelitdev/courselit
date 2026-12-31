import { describe, expect, it } from "bun:test";
import { PRIVATE_IMAGE_MESSAGE, privateImageErrorMessage } from "./private-image";
import { websiteErrorMessage } from "./website-content";

describe("a private file chosen for a public place", () => {
  it("asks for a public image", () => {
    expect(privateImageErrorMessage("private_media_not_allowed")).toBe(
      PRIVATE_IMAGE_MESSAGE,
    );
    expect(
      websiteErrorMessage({ details: { reason: "private_media_not_allowed" } }),
    ).toBe(PRIVATE_IMAGE_MESSAGE);
  });

  it("leaves other refusals alone", () => {
    expect(privateImageErrorMessage("slug_taken")).toBeNull();
    expect(privateImageErrorMessage(undefined)).toBeNull();
  });
});
