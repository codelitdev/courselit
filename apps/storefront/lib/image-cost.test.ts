import { describe, expect, it } from "bun:test";
import { bitmapPixels, isDrawableImage, isDrawableSvg } from "./image-cost";

function pngHeader(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.write("IHDR", 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

function jpegHeader(width: number, height: number): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0, 4, 1, 2]);
  const table = Buffer.from([0xff, 0xc4, 0, 4, 9, 9]);
  const frame = Buffer.from([0xff, 0xc2, 0, 11, 8, 0, 0, 0, 0, 1, 1, 1, 1]);
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, table, frame]);
}

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 64 64">${body}</svg>`;
/** `levels` groups, each drawing the one before it twice. */
const doubling = (levels: number) => {
  let body = '<g id="a0"><path d="M0 0h9"/></g>';
  for (let i = 1; i <= levels; i += 1) {
    body += `<g id="a${i}"><use xlink:href="#a${i - 1}"/><use href="#a${i - 1}"/></g>`;
  }
  return svg(`<defs>${body}</defs><use href="#a${levels}"/>`);
};

describe("bitmap size", () => {
  it("reads PNG and JPEG dimensions", () => {
    expect(bitmapPixels(pngHeader(300, 200))).toBe(60_000);
    expect(bitmapPixels(jpegHeader(640, 480))).toBe(307_200);
    expect(bitmapPixels(Buffer.from("RIFF....WEBP"))).toBeNull();
    expect(bitmapPixels(Buffer.from([0xff, 0xd8, 0xff]))).toBeNull();
  });

  it("draws ordinary logos and refuses very large ones", () => {
    expect(isDrawableImage("image/png", pngHeader(4096, 4096))).toBe(true);
    expect(isDrawableImage("image/png", pngHeader(20_000, 20_000))).toBe(false);
    expect(isDrawableImage("image/jpeg", jpegHeader(30_000, 30_000))).toBe(false);
    expect(isDrawableImage("image/png", Buffer.from("not an image"))).toBe(false);
  });
});

describe("SVG logos", () => {
  it("draws what design tools export", () => {
    const illustrator = `<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/x.dtd" [
      <!ENTITY ns_svg "http://www.w3.org/2000/svg">]>${svg(
        `<style type="text/css"><![CDATA[.st0{fill:url(#g)} .st1{clip-path:url(#c)}]]></style>
        <linearGradient id="g">${'<stop offset="0"/>'.repeat(6)}</linearGradient><clipPath id="c"><rect width="9" height="9"/></clipPath>
        ${'<path class="st0" d="M0 0h9"/>'.repeat(1500)}<g class="st1"><path d="M0 0"/></g>`,
      )}`;
    const figma = svg(
      `<g filter="url(#f)">${'<path d="M0 0h9" fill="url(#g)"/>'.repeat(40)}</g><mask id="m"><path d="M0 0"/></mask><g mask="url(#m)"><path d="M0 0"/></g>
      <defs><filter id="f"><feFlood/><feColorMatrix/><feOffset/><feGaussianBlur stdDeviation="2"/><feComposite/><feBlend/><feBlend/></filter></defs>`,
    );
    const embedded = svg(
      `<image href="data:image/png;base64,${pngHeader(500, 500).toString("base64")}"/>`,
    );
    for (const source of [
      svg("<path d='M0 0'/>"),
      illustrator,
      figma,
      embedded,
      doubling(3),
    ]) {
      expect(isDrawableSvg(source)).toBe(true);
    }
  });

  it("refuses files that would take very long to draw", () => {
    const masks = Array.from(
      { length: 9 },
      (_, i) => `<mask id="m${i + 1}">${`<rect mask="url(#m${i})"/>`.repeat(3)}</mask>`,
    ).join("");
    const sources = [
      doubling(17),
      doubling(17).replaceAll('"#a', '"&#35;a'),
      svg(`${masks}<rect mask="url(#m9)"/>`),
      svg(`<style>.x{mask:url(#m9)}</style>${masks}<rect class="x"/>`),
      svg(
        `<filter id="f"><feTurbulence/></filter>${'<rect filter="url(#f)"/>'.repeat(60)}`,
      ),
      svg("<circle/>".repeat(6000)),
      `<!DOCTYPE svg [<!ENTITY a "<g/>">]>${svg("&a;")}`,
      svg(
        `<image href="data:image/png;base64,${pngHeader(20_000, 20_000).toString("base64")}"/>`,
      ),
      svg("<g>".repeat(5000)),
    ];
    for (const source of sources) expect(isDrawableSvg(source)).toBe(false);
  });

  it("copes with parts that refer to themselves", () => {
    expect(isDrawableSvg(svg('<g id="a"><use href="#a"/></g>'))).toBe(true);
  });
});
