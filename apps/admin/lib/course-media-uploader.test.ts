import { describe, expect, it } from "bun:test";
import { uploadCourseLitMedia, uploadErrorMessage } from "./course-media-uploader";

describe("uploadCourseLitMedia", () => {
  it("says an empty file is empty, without asking the API (#1393)", async () => {
    const realFetch = globalThis.fetch;
    let asked = false;
    globalThis.fetch = (async () => {
      asked = true;
      return Response.json({});
    }) as unknown as typeof fetch;
    try {
      await expect(
        uploadCourseLitMedia(
          { schoolId: "sch_1", purpose: "downloadable_file", accessPolicy: "private" },
          new File([], "guide.pdf"),
          { fileName: "guide.pdf" },
        ),
      ).rejects.toThrow("This file is empty");
      expect(asked).toBe(false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("uploadErrorMessage", () => {
  it("explains a full plan and falls back to the API's message", () => {
    expect(
      uploadErrorMessage({ details: { reason: "plan_limit_reached" } }, "x"),
    ).toContain("out of storage");
    expect(
      uploadErrorMessage({ details: { reason: "uploads_unavailable" } }, "x"),
    ).toContain("unavailable right now");
    expect(uploadErrorMessage({ message: "Nope" }, "x")).toBe("Nope");
    expect(uploadErrorMessage(null, "Unable.")).toBe("Unable.");
  });

  it("names the plan's largest file when a file is too large for the plan", () => {
    expect(
      uploadErrorMessage(
        {
          details: {
            reason: "plan_limit_reached",
            limit: "max_upload_bytes",
            allowed: 100 * 1024 * 1024,
          },
        },
        "x",
      ),
    ).toContain("100 MB per file");
    expect(
      uploadErrorMessage(
        { details: { reason: "plan_limit_reached", limit: "max_upload_bytes" } },
        "x",
      ),
    ).toContain("larger than your plan allows");
  });

  it("says a school without a plan needs one instead of naming a 0-byte limit", () => {
    const message = uploadErrorMessage(
      {
        details: {
          reason: "plan_limit_reached",
          limit: "max_upload_bytes",
          allowed: 0,
        },
      },
      "x",
    );
    expect(message).toContain("needs a plan");
    expect(message).not.toContain("0 bytes");
  });

  it("says why a file of the wrong type is refused", () => {
    expect(
      uploadErrorMessage({ details: { reason: "unsupported_media_type" } }, "x"),
    ).toContain("can't be used here");
    expect(
      uploadErrorMessage({ details: { reason: "media_content_mismatch" } }, "x"),
    ).toContain("isn't what its name says");
  });

  it("names the branding image limit when a logo is refused", () => {
    for (const reason of ["file_too_large", "logo_too_large"]) {
      expect(uploadErrorMessage({ details: { reason } }, "x")).toBe(
        "Choose an image under 2 MB.",
      );
    }
    for (const reason of ["unsupported_branding_type", "logo_not_image"]) {
      expect(uploadErrorMessage({ details: { reason } }, "x")).toBe(
        "Choose an image file.",
      );
    }
  });
});
