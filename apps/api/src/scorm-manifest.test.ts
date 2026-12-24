import { describe, expect, it } from "bun:test";
import { zipSync } from "fflate";
import { parseScormManifest } from "./scorm.js";
import { isScorm2004, organizationTitle, tagAttributes } from "./scorm-manifest.js";

const encode = (value: string) => new TextEncoder().encode(value);

function elapsed(run: () => unknown) {
  const start = performance.now();
  run();
  return performance.now() - start;
}

describe("SCORM manifest reading", () => {
  it("reads the first organization's title, without markup", () => {
    expect(
      organizationTitle(
        "<title>Manifest</title><organizations><ORGANIZATION id='a'>" +
          "<title lang='en'> Safety <b>first</b> </title><item><title>One</title></item>",
      ),
    ).toBe("Safety first");
    expect(organizationTitle("<organization><item/></organization>")).toBeNull();
    expect(organizationTitle("<organization><title>Open")).toBeNull();
    expect(organizationTitle("<organization><title> </title>")).toBeNull();
  });

  it("lists a tag's attributes and skips tags that only share a prefix", () => {
    expect([
      ...tagAttributes(
        '<resources><resource id="a"/><Resource\n id="b"></resources>',
        "resource",
      ),
    ]).toEqual([' id="a"/', '\n id="b"']);
  });

  it("tells SCORM 2004 from 1.2", () => {
    expect(
      isScorm2004('<manifest xmlns:x="http://www.adlnet.org/xsd/adlcp_v1p3">'),
    ).toBe(true);
    expect(isScorm2004("<schemaversion>2004 3rd Edition</schemaversion>")).toBe(true);
    expect(isScorm2004("<schemaVersion>1.2</schemaVersion><title>2004</title>")).toBe(
      false,
    );
    expect(
      isScorm2004(
        "<schemaversion>1.2</schemaversion><schemaversion>CAM 2004</schemaversion>",
      ),
    ).toBe(true);
  });

  it("reads a large manifest with unclosed tags in one pass", () => {
    const times = 60_000;
    expect(
      elapsed(() => {
        organizationTitle("<organization>".repeat(times) + "<title>".repeat(times));
        organizationTitle(`<organization><title>${"<".repeat(times * 10)}</title>`);
        isScorm2004("schemaversion>".repeat(times));
        isScorm2004(`${"schemaversion>".repeat(times)}<2004`);
        isScorm2004("schemaversion".repeat(times));
        [...tagAttributes("<resource ".repeat(times), "resource")];
      }),
    ).toBeLessThan(1_000);
  });

  it("unpacks only the manifest, and refuses an oversized one", () => {
    const manifest =
      '<manifest><organization><title>Big</title><item identifierref="r"/></organization>' +
      '<resource identifier="r" href="index.html"/></manifest>';
    const archive = zipSync({
      "imsmanifest.xml": encode(manifest),
      "index.html": encode("<h1>Hi</h1>"),
      "media/": new Uint8Array(),
      "media/video.mp4": new Uint8Array(1_000),
    });
    // The other entries aren't read: a damaged one doesn't matter here.
    const nameAt = Buffer.from(archive).indexOf("media/video.mp4");
    archive.fill(0xff, nameAt + 15, nameAt + 20);
    expect(parseScormManifest(archive)).toMatchObject({
      title: "Big",
      entryPoint: "index.html",
      fileCount: 3,
    });
    expect(() =>
      parseScormManifest(
        zipSync({ "imsmanifest.xml": new Uint8Array(10 * 1024 * 1024 + 1) }),
      ),
    ).toThrow("scorm_manifest_too_large");
  });
});
