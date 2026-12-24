import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { extractZip } from "./scorm-extract";

const encode = (value: string) => new TextEncoder().encode(value);
const limits = { maxTotalBytes: 1_000, maxEntries: 5, batchBytes: 100 };

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "scorm-extract-"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("extractZip", () => {
  it("writes every file, whatever batch it falls in", async () => {
    const files = {
      "index.html": encode("<h1>Hi</h1>"),
      "a/one.txt": encode("1".repeat(90)),
      "a/two.txt": encode("2".repeat(300)),
      "a/b/three.txt": encode("3"),
    };
    const target = path.join(root, "package");
    await extractZip(zipSync(files), target, limits);
    for (const [name, content] of Object.entries(files)) {
      expect(new Uint8Array(await readFile(path.join(target, name)))).toEqual(content);
    }
  });

  it("reads packages that list their folders", async () => {
    const target = path.join(root, "package");
    await extractZip(
      zipSync({ "media/": new Uint8Array(), "media/a.txt": encode("a") }),
      target,
      limits,
    );
    expect(await readFile(path.join(target, "media/a.txt"), "utf8")).toBe("a");
  });

  it("keeps files inside the package folder", async () => {
    const target = path.join(root, "package");
    await extractZip(
      zipSync({ "../outside.txt": encode("x"), "ok.txt": encode("ok") }),
      target,
      limits,
    );
    expect(await readdir(root)).toEqual(["package"]);
    expect(await readdir(target)).toEqual(["ok.txt"]);
  });

  it("refuses a package that unpacks too large or holds too many files", async () => {
    const target = path.join(root, "package");
    expect(
      extractZip(zipSync({ a: new Uint8Array(1_001) }), target, limits),
    ).rejects.toThrow("scorm_package_too_large");
    const many = Object.fromEntries([..."abcdef"].map((name) => [name, encode(name)]));
    expect(extractZip(zipSync(many), target, limits)).rejects.toThrow(
      "scorm_package_too_many_files",
    );
    expect(stat(target)).rejects.toThrow();
  });
});
