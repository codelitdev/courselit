import { describe, expect, it } from "bun:test";
import { saveEmailContent } from "./email-content-save";
import { DELETED_IMAGE_MESSAGE, rememberLibraryImage } from "./email-library-images";

/** A mail service that, like the real one, takes a broadcast's subject only
 * from its title. */
function fakeApi(fail: (path: string) => Response | null = () => null) {
  const state = { subject: "Spring sale", bodies: [] as Record<string, unknown>[] };
  const schoolFetch = async (path: string, init?: RequestInit) => {
    const failure = fail(path);
    if (failure) return failure;
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    state.bodies.push(body);
    if (typeof body.title === "string") state.subject = body.title;
    return new Response("{}");
  };
  return { state, schoolFetch };
}

const broadcast = {
  type: "broadcast" as const,
  sequenceId: "seq_1",
  emailId: "e1",
  subject: "Spring sale",
  content: { content: [] },
};

describe("saveEmailContent", () => {
  it("sends a broadcast with the last subject saved, also when it was changed back", async () => {
    const { state, schoolFetch } = fakeApi();
    await saveEmailContent(schoolFetch, { ...broadcast, subject: "Spring sale 50%" });
    expect(state.subject).toBe("Spring sale 50%");
    await saveEmailContent(schoolFetch, broadcast);
    expect(state.subject).toBe("Spring sale");
  });

  it("fails when the subject wasn't saved", async () => {
    const { schoolFetch } = fakeApi((path) =>
      path.includes("/emails/") ? null : new Response("busy", { status: 503 }),
    );
    expect(saveEmailContent(schoolFetch, broadcast)).rejects.toThrow("the subject isn't");
  });

  it("refuses a broadcast subject too long to be its title, before saving anything", async () => {
    const { state, schoolFetch } = fakeApi();
    expect(
      saveEmailContent(schoolFetch, { ...broadcast, subject: "x".repeat(201) }),
    ).rejects.toThrow("200 characters");
    expect(state.bodies).toHaveLength(0);
  });

  it("gives the reason the content was refused", async () => {
    const { schoolFetch } = fakeApi(() =>
      Response.json(
        { message: "Validation failed", details: { reason: "A button or link has no address." } },
        { status: 400 },
      ),
    );
    expect(saveEmailContent(schoolFetch, broadcast)).rejects.toThrow(
      "A button or link has no address.",
    );
  });

  describe("images picked from the library", () => {
    const withImage = (src: string) => ({
      ...broadcast,
      content: {
        content: [
          { blockType: "conditional", settings: { content: [{ settings: { src } }] } },
        ],
      },
    });
    /** Answers for the library with `media`, and saves like `fakeApi`. */
    const setup = (media: () => Response) => {
      const api = fakeApi();
      const lookups: string[] = [];
      return {
        ...api,
        lookups,
        schoolFetch: async (path: string, init?: RequestInit) => {
          if (!path.startsWith("/api/v1/media/")) return api.schoolFetch(path, init);
          lookups.push(path);
          return media();
        },
      };
    };

    it("refuses one deleted since it was picked, before saving anything", async () => {
      rememberLibraryImage("https://media.test/gone.png", "med_gone");
      const { state, schoolFetch, lookups } = setup(() => new Response("", { status: 404 }));
      await expect(
        saveEmailContent(schoolFetch, withImage("https://media.test/gone.png")),
      ).rejects.toThrow(DELETED_IMAGE_MESSAGE);
      expect(lookups).toEqual(["/api/v1/media/med_gone"]);
      expect(state.bodies).toHaveLength(0);
      // Once it is replaced, the email saves.
      await saveEmailContent(schoolFetch, withImage("https://images.unsplash.com/x"));
      expect(state.bodies).toHaveLength(2);
    });

    it("saves one that is still there, or can't be checked", async () => {
      rememberLibraryImage("https://media.test/a.png", "med_a");
      for (const media of [
        () => Response.json({ id: "med_a" }),
        () => new Response("busy", { status: 503 }),
        () => {
          throw new TypeError("network");
        },
      ]) {
        const { state, schoolFetch } = setup(media);
        await saveEmailContent(schoolFetch, withImage("https://media.test/a.png"));
        expect(state.bodies).toHaveLength(2);
      }
    });
  });

  it("leaves a sequence's title and publishing alone", async () => {
    const { state, schoolFetch } = fakeApi();
    await saveEmailContent(schoolFetch, { ...broadcast, type: "sequence" });
    expect(state.bodies).toEqual([{ subject: "Spring sale", content: { content: [] } }]);
  });
});
