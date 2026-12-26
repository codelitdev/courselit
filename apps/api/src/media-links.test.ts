import { describe, expect, it } from "bun:test";
import { createPublicId, uuidv7 } from "@codelitdev/platform";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import {
  communityContentAccepted,
  type MediaLitAsset,
  MemoryMediaLitClient,
} from "./media.js";
import {
  linkStaysValid,
  linkWithoutSignature,
  signedLinkExpiry,
  withFreshLinks,
} from "./media-links.js";
import { newlyChosen } from "./public-artwork.js";
import { createPgliteRuntime, freezeRuntimeClock } from "./runtime.js";
import { seedWorld } from "./seed.js";
import { dispatch } from "./test-learner-auth.js";

const HOUR = 60 * 60 * 1000;
const signed = (file: string, expires: number, signature = "old") =>
  `https://cdn.test/${file}?Expires=${Math.floor(expires / 1000)}&Signature=${signature}&Key-Pair-Id=K`;

/** Signs a new link, good for an hour, each time a file is read. */
class SigningClient extends MemoryMediaLitClient {
  reads: string[] = [];
  answer: "fresh" | "fails" | "hangs" = "fresh";

  override async getAsset(input: {
    schoolId: string;
    mediaLitId: string;
  }): Promise<MediaLitAsset> {
    this.reads.push(input.mediaLitId);
    if (this.answer === "fails") throw new Error("connection refused");
    if (this.answer === "hangs") await new Promise(() => {});
    return {
      mediaLitId: input.mediaLitId,
      group: input.schoolId,
      canonicalUrl: signed(input.mediaLitId, Date.now() + HOUR, "new"),
      thumbnailUrl: null,
      fileName: "cover.png",
      mimeType: "image/png",
      byteSize: 10,
      width: null,
      height: null,
    };
  }
}

describe("signed links", () => {
  it("knows when a link stops working", () => {
    expect(signedLinkExpiry(signed("a", 1_700_000_000_000))).toEqual(
      new Date(1_700_000_000_000),
    );
    expect(
      signedLinkExpiry(
        "https://s3.test/a?X-Amz-Date=20260301T100000Z&X-Amz-Expires=3600&X-Amz-Signature=x",
      ),
    ).toEqual(new Date("2026-03-01T11:00:00Z"));
    expect(signedLinkExpiry("https://cdn.test/a.png")).toBeNull();
    expect(signedLinkExpiry("not a link")).toBeNull();
  });

  it("keeps a link only while it works for some time yet", () => {
    const now = Date.now();
    expect(linkStaysValid(signed("a", now + HOUR), now)).toBe(true);
    expect(linkStaysValid(signed("a", now + 60_000), now)).toBe(false);
    expect(linkStaysValid(signed("a", now - HOUR), now)).toBe(false);
    expect(linkStaysValid("https://cdn.test/a", now)).toBe(false);
  });

  it("names the same file however often it is signed", () => {
    expect(linkWithoutSignature(signed("a", 1))).toBe("https://cdn.test/a");
    expect(linkWithoutSignature("https://cdn.test/a?v=2")).toBe("https://cdn.test/a?v=2");
  });
});

describe("withFreshLinks", () => {
  const row = (
    id: string,
    canonicalUrl: string,
    accessPolicy: "public" | "private" = "private",
  ) => ({
    schoolId: "school",
    mediaLitId: id,
    mediaLitGroup: null,
    accessPolicy,
    canonicalUrl,
  });

  it("renews expired links once, and leaves working and public ones alone", async () => {
    const client = new SigningClient();
    const rows = [
      row("links-expired", signed("links-expired", Date.now() - HOUR)),
      row("links-working", signed("links-working", Date.now() + HOUR)),
      row("links-public", "https://cdn.test/public.png", "public"),
      row("links-expired", signed("links-expired", Date.now() - HOUR)),
    ];
    const urls = (await withFreshLinks(rows, client)).map((item) => item.canonicalUrl);
    expect(urls[0]).toContain("Signature=new");
    expect(urls[3]).toBe(urls[0]!);
    expect(urls.slice(1, 3)).toEqual([rows[1]!.canonicalUrl, rows[2]!.canonicalUrl]);
    await withFreshLinks(rows, client);
    expect(client.reads).toEqual(["links-expired"]);
  });

  it("falls back to the saved link when the file can't be read", async () => {
    const client = new SigningClient();
    const rows = [row("links-down", signed("links-down", Date.now() - HOUR))];
    client.answer = "fails";
    expect(await withFreshLinks(rows, client)).toEqual(rows);
    client.answer = "hangs";
    expect(await withFreshLinks(rows, client)).toEqual(rows);
    expect(await withFreshLinks(rows, undefined)).toEqual(rows);
  });

  it("never takes a link of another school's file", async () => {
    const client = new SigningClient();
    const rows = [row("links-foreign", signed("links-foreign", Date.now() - HOUR))];
    const read = client.getAsset.bind(client);
    client.getAsset = async (input) => ({ ...(await read(input)), group: "other" });
    expect(await withFreshLinks(rows, client)).toEqual(rows);
  });
});

describe("newlyChosen", () => {
  it("skips what the record already shows, by id or by link", () => {
    const current = [{ mediaId: "med_1", url: signed("one", 1) }];
    expect(newlyChosen([{ mediaId: "med_1", url: signed("one", 2) }], current)).toEqual([]);
    expect(newlyChosen([{ url: signed("one", 2) }], current)).toEqual([]);
    expect(newlyChosen([null, undefined, { mediaId: null }], current)).toEqual([]);
    const other = { mediaId: "med_2" };
    expect(newlyChosen([other], current)).toEqual([other]);
    const link = { url: signed("two", 1) };
    expect(newlyChosen([link], current)).toEqual([link]);
  });
});

describe.serial("private images in public places", () => {
  it("refuses new ones, keeps those already there, and returns working links", async () => {
    const clock = freezeRuntimeClock(new Date("2026-03-01T00:00:00.000Z"));
    const mediaLit = new SigningClient();
    const runtime = await createPgliteRuntime({ clock, mediaLit });
    try {
      const world = await seedWorld(runtime, clock);
      const headers = {
        cookie: world.owner.sessionCookie,
        "x-school-id": world.schoolA.publicId,
      };
      const call = (
        method: "GET" | "POST" | "PATCH" | "PUT",
        path: string,
        body?: unknown,
      ) => dispatch(runtime, { method, path, headers, body });
      const library = async (name: string, accessPolicy: "public" | "private") => {
        const mediaId = createPublicId("med", clock);
        const url =
          accessPolicy === "private"
            ? signed(name, Date.now() - HOUR)
            : `https://cdn.test/${name}`;
        const id = uuidv7(clock);
        await runtime.db.insert(schema.media).values({
          id,
          publicId: mediaId,
          schoolId: world.schoolA.id,
          mediaLitId: `artwork-${name}`,
          canonicalUrl: url,
          fileName: `${name}.png`,
          mimeType: "image/png",
          byteSize: 10,
          kind: "image",
          altText: "",
          caption: "",
          accessPolicy,
          status: "active",
          createdBy: world.owner.id,
          createdAt: clock.now(),
          updatedAt: clock.now(),
        });
        return { id, mediaId, url };
      };
      const hidden = await library("hidden", "private");
      const kept = await library("kept", "private");
      const open = await library("open", "public");
      const ref = ({ mediaId, url }: { mediaId: string; url: string }) => ({ mediaId, url });
      const refused = (response: { status: number; body?: unknown }) => {
        expect(response.status).toBe(400);
        expect(response.body).toMatchObject({
          details: { reason: "private_media_not_allowed" },
        });
      };

      const created = await call("POST", "/v1/products", { kind: "course", title: "Clay" });
      const productId = (created.body as { id: string }).id;
      const community = (await call("GET", "/v1/community")).body as { id: string };
      const blog = (await call("POST", "/v1/school/website/blogs", { title: "News" }))
        .body as { id: string };
      const covers = [
        `/v1/products/${productId}`,
        `/v1/communities/${community.id}`,
        `/v1/school/website/blogs/${blog.id}`,
      ];
      for (const path of covers) {
        refused(await call("PATCH", path, { featuredImage: ref(hidden) }));
        // The same file, named only by a link made for it later.
        refused(
          await call("PATCH", path, {
            featuredImage: { url: signed("hidden", Date.now() + HOUR, "other") },
          }),
        );
        expect((await call("PATCH", path, { featuredImage: ref(open) })).status).toBe(200);
      }
      const template = {
        title: "Certificate",
        subtitle: "Awarded to",
        description: "",
        signatureName: "",
        signatureDesignation: "",
        signatureImageId: null as string | null,
        logoId: null as string | null,
      };
      const certificate = `/v1/products/${productId}/certificate-template`;
      refused(await call("PUT", certificate, { ...template, logoId: hidden.mediaId }));
      refused(
        await call("PUT", certificate, { ...template, signatureImageId: hidden.mediaId }),
      );
      expect(
        (await call("PUT", certificate, { ...template, logoId: open.mediaId })).status,
      ).toBe(200);

      // Records from before the rule, showing a private file.
      const image = ref(kept);
      await runtime.db.update(schema.products).set({ featuredImage: image });
      await runtime.db.update(schema.communities).set({ featuredImage: image });
      await runtime.db.update(schema.blogPosts).set({ draftFeaturedImage: image });
      await runtime.db
        .update(schema.certificateTemplates)
        .set({ template: JSON.stringify({ ...template, logoId: kept.mediaId }) });
      await runtime.db
        .update(schema.mediaReferences)
        .set({ mediaId: kept.id })
        .where(eq(schema.mediaReferences.mediaId, open.id));
      for (const path of covers) {
        const changed = path.includes("communities")
          ? { description: "" }
          : { title: "Renamed" };
        expect((await call("PATCH", path, changed)).status).toBe(200);
        const saved = await call("PATCH", path, { featuredImage: image });
        expect(saved.status).toBe(200);
        expect(JSON.stringify(saved.body)).toContain("Signature=new");
        const read = await call("GET", path.includes("communities") ? "/v1/community" : path);
        expect(JSON.stringify(read.body)).toContain("Signature=new");
        expect(JSON.stringify(read.body)).not.toContain("Signature=old");
      }
      expect(
        (await call("PUT", certificate, { ...template, title: "New", logoId: kept.mediaId }))
          .status,
      ).toBe(200);

      // The media endpoints.
      const one = await call("GET", `/v1/media/${kept.mediaId}`);
      expect((one.body as { canonicalUrl: string }).canonicalUrl).toContain("Signature=new");
      const patched = await call("PATCH", `/v1/media/${kept.mediaId}`, { altText: "Pot" });
      expect(patched.body).toMatchObject({
        altText: "Pot",
        canonicalUrl: expect.stringContaining("Signature=new"),
      });
      const listed = await call("GET", "/v1/media");
      const items = (listed.body as { items: { id: string; canonicalUrl: string }[] }).items;
      expect(items).toHaveLength(3);
      for (const item of items) {
        if (item.id === open.mediaId) expect(item.canonicalUrl).toBe(open.url);
        else expect(item.canonicalUrl).toContain("Signature=new");
      }

      // Text with an image whose link was renewed is still the library's.
      const text = (src: string) =>
        JSON.stringify({ type: "doc", content: [{ type: "image", attrs: { src } }] });
      const accepted = (src: string) =>
        communityContentAccepted(runtime.db, world.schoolA.id, text(src));
      expect(await accepted(signed("kept", Date.now() + HOUR, "new"))).toBe(true);
      expect(await accepted(signed("elsewhere", Date.now() + HOUR))).toBe(false);
      expect(await accepted("https://cdn.test/open")).toBe(true);
    } finally {
      await runtime.close();
    }
  });
});
