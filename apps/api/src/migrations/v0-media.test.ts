import { describe, expect, it } from "bun:test";
import { parseV0Media } from "./v0-media.js";

describe("v0 media records", () => {
  const record = {
    mediaId: "file-1",
    file: "https://media.example/file-1",
    thumbnail: "https://media.example/file-1/thumb",
    mimeType: "video/mp4",
  };

  it("keeps a public file's addresses, and none of a private file's", () => {
    expect(parseV0Media({ ...record, access: "public" })).toMatchObject({
      url: record.file,
      thumbnailUrl: record.thumbnail,
    });
    // A private file's are signed when it's read.
    expect(parseV0Media({ ...record, access: "private" })).toMatchObject({
      url: null,
      thumbnailUrl: null,
      accessPolicy: "private",
    });
  });
});
