import { describe, expect, it, spyOn } from "bun:test";
import { UPLOAD_FAILED_MESSAGE, uploadAuthorizedMedia } from "./media-upload";

describe("uploadAuthorizedMedia", () => {
  it("fails with plain words, not the upload client's own error", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response("The link is invalid", { status: 401 }),
    });
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const failure = await uploadAuthorizedMedia(
        new File(["hello"], "Priya’s photo.png", { type: "image/png" }),
        {
          uploadId: "upl_1",
          uploadUrl: `http://127.0.0.1:${server.port}/files`,
          uploadProtocol: "tus",
          uploadMethod: "POST",
        },
        { accessPolicy: "public" },
      ).catch((error: Error) => error);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe(UPLOAD_FAILED_MESSAGE);
      expect(logged).toHaveBeenCalled();
    } finally {
      logged.mockRestore();
      await server.stop(true);
    }
  });
});
