import { describe, expect, it } from "bun:test";
import type { CourseLitMedia } from "@/lib/course-media-uploader";
import { emailImageFromSelection } from "./email-image-uploader";

const media = (over: Partial<CourseLitMedia> = {}) =>
  ({ id: "med_1", url: "https://media.test/a.webp", alt: null, ...over }) as CourseLitMedia;

describe("emailImageFromSelection", () => {
  it("uses the library file's address, not its thumbnail", () => {
    expect(
      emailImageFromSelection({
        src: "https://media.test/thumb.webp",
        media: media({ thumbnailUrl: "https://media.test/thumb.webp", alt: "A desk" }),
      }),
    ).toEqual({ src: "https://media.test/a.webp", alt: "A desk" });
  });

  it("takes an Unsplash photo, which has no library entry", () => {
    expect(
      emailImageFromSelection({ src: "https://images.unsplash.com/x", alt: "Hills" }),
    ).toEqual({ src: "https://images.unsplash.com/x", alt: "Hills" });
  });

  it("leaves the block's alt text alone when the image has none", () => {
    expect(emailImageFromSelection({ src: "x", alt: " ", media: media() })).toEqual({
      src: "https://media.test/a.webp",
    });
  });

  it("doesn't use the file name as alt text", () => {
    expect(
      emailImageFromSelection({
        src: "x",
        alt: "pic.png",
        fileName: "pic.png",
        media: media({ alt: "pic.png", fileName: "pic.webp" }),
      }),
    ).toEqual({ src: "https://media.test/a.webp" });
  });
});
