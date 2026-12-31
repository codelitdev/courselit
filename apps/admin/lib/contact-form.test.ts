import { describe, expect, it } from "bun:test";
import { type ContactForm, contactChanges } from "./contact-form";

const saved: ContactForm = {
  name: "Ada",
  bio: "",
  status: "active",
  subscribed: true,
  tags: ["vip"],
};

describe("contactChanges", () => {
  it("has nothing to save when only spaces or the order of tags differ", () => {
    const tagged = { ...saved, tags: ["vip", "odd"] };
    expect(
      contactChanges(tagged, { ...tagged, name: " Ada ", tags: ["odd", "vip"] }),
    ).toEqual({ profile: null, marketing: null });
  });

  it("saves a tag without touching the subscription", () => {
    expect(contactChanges(saved, { ...saved, tags: ["vip", "odd"] })).toEqual({
      profile: null,
      marketing: { tags: ["vip", "odd"] },
    });
  });

  it("saves a subscription without touching the tags", () => {
    expect(contactChanges(saved, { ...saved, subscribed: false }).marketing).toEqual({
      subscribed: false,
    });
  });

  it("saves only the profile fields that changed", () => {
    expect(contactChanges(saved, { ...saved, bio: " Hi ", status: "deactivated" })).toEqual({
      profile: { bio: "Hi", status: "deactivated" },
      marketing: null,
    });
  });
});
