import { afterEach, describe, expect, it } from "bun:test";
import { getLearnerMessages } from "@courselit/learner-i18n";
import { createTranslator } from "use-intl";
import { uploadAuthorizedMedia } from "./media-upload";
import type { UploadMessagesTranslator } from "./upload-errors";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const t = createTranslator({
  locale: "it",
  messages: getLearnerMessages("it"),
  namespace: "editor",
}) as UploadMessagesTranslator;

const authorization = {
  uploadId: "up_1",
  uploadUrl: "https://media.example/upload",
  uploadProtocol: "direct" as const,
  uploadMethod: "PUT" as const,
};

describe("uploadAuthorizedMedia", () => {
  it("explains a rejected upload in the school's language", async () => {
    globalThis.fetch = (async () => new Response("", { status: 500 })) as typeof fetch;
    await expect(
      uploadAuthorizedMedia(new File(["x"], "a.png"), authorization, {
        accessPolicy: "private",
        t,
      }),
    ).rejects.toThrow("Il servizio multimediale ha rifiutato il caricamento.");
  });

  it("explains a missing media ID in the school's language", async () => {
    globalThis.fetch = (async () => Response.json({})) as unknown as typeof fetch;
    await expect(
      uploadAuthorizedMedia(new File(["x"], "a.png"), authorization, {
        accessPolicy: "private",
        t,
      }),
    ).rejects.toThrow("Il servizio multimediale non ha restituito un ID media.");
  });
});
