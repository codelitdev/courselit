/**
 * What drawing an image would cost the icon renderer, read from the file
 * before it is decoded. A small file can hold a very large bitmap, or an SVG
 * whose parts repeat each other many times over.
 */

/** About 5000 × 5000: decoded, 100 MB. */
const MAX_PIXELS = 25_000_000;
/** In drawn shapes; a few seconds of drawing at the most. */
const MAX_SVG_COST = 5000;
/** Filter steps by how many shapes one takes the time of, as measured. */
const FILTER_STEP_COST = 20;
const SLOW_FILTER_STEP_COSTS: Record<string, number> = {
  feGaussianBlur: 150,
  feDropShadow: 200,
  feTurbulence: 500,
  feMorphology: 1500,
  feConvolveMatrix: 1500,
};
const LAYER_COST = 10;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width × height of a PNG or JPEG, or null for anything else. */
export function bitmapPixels(bytes: Buffer): number | null {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return bytes.readUInt32BE(16) * bytes.readUInt32BE(20);
  }
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) {
      offset += 1; // Padding before a marker.
      continue;
    }
    // Start of frame, except the Huffman, arithmetic and JPG markers between.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return bytes.readUInt16BE(offset + 5) * bytes.readUInt16BE(offset + 7);
    }
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  return null;
}

type SvgNode = { name: string; refs: string[]; children: SvgNode[]; pixels: number };

const TAG = /<(\/?)([\w:.-]+)((?:[^<>"']|"[^"]*"|'[^']*')*)>/g;
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const URL_REFERENCE = /url\(\s*["']?#([^"')\s]+)/g;
/** Drawn into a layer of their own each time they are used. */
const LAYERS = new Set(["mask", "clipPath", "pattern", "marker"]);

function decodeCharacters(value: string): string {
  return value
    .replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7}));/gi, (_, hex, decimal) => {
      const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
      return code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function dataImagePixels(href: string): number {
  const match = /^\s*data:image\/(?:png|jpe?g)[^,]*;base64,([\s\S]*)$/i.exec(href);
  // Nested SVGs and formats whose size isn't read count as too large.
  if (!match) return /^\s*data:/i.test(href) ? Number.POSITIVE_INFINITY : 0;
  return bitmapPixels(Buffer.from(match[1]!, "base64")) ?? Number.POSITIVE_INFINITY;
}

/** Whether an SVG logo is simple enough to draw. */
export function isDrawableSvg(source: string): boolean {
  // Older Illustrator files declare their namespace addresses as entities;
  // an entity holding anything else could hide markup or references.
  for (const [, value] of source.matchAll(/<!ENTITY\s+[^"'>]*["']([^"']*)["']/g)) {
    if (!/^https?:\/\/[^<&]*$/.test(value!)) return false;
  }
  let css = "";
  const text = source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/g, (_, content) => {
      css += content;
      return "";
    })
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");

  // Class rules can point at gradients, masks and filters too.
  const classRefs = new Map<string, string[]>();
  const everyRefs: string[] = [];
  for (const [, selector, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const refs = [...body!.matchAll(URL_REFERENCE)].map((match) => match[1]!);
    if (refs.length === 0) continue;
    const classes = [...selector!.matchAll(/\.([\w-]+)/g)].map((match) => match[1]!);
    if (classes.length === 0) everyRefs.push(...refs);
    for (const name of classes) {
      classRefs.set(name, [...(classRefs.get(name) ?? []), ...refs]);
    }
  }

  const root: SvgNode = { name: "", refs: [], children: [], pixels: 0 };
  const byId = new Map<string, SvgNode>();
  const open = [root];
  for (const [, closing, qualified, rawAttributes] of text.matchAll(TAG)) {
    const name = qualified!.replace(/^.*:/, "");
    if (closing) {
      if (open.length > 1) open.pop();
      continue;
    }
    const node: SvgNode = { name, refs: [...everyRefs], children: [], pixels: 0 };
    for (const [, attribute, double, single] of rawAttributes!.matchAll(ATTRIBUTE)) {
      const value = decodeCharacters(double ?? single ?? "");
      if (attribute === "id" && !byId.has(value)) byId.set(value, node);
      if (attribute === "class") {
        for (const token of value.split(/\s+/))
          node.refs.push(...(classRefs.get(token) ?? []));
      }
      if (/(?:^|:)href$/.test(attribute!)) {
        if (name === "use" || name === "pattern")
          node.refs.push(value.replace(/^\s*#/, "").trim());
        if (name === "image" || name === "feImage")
          node.pixels = dataImagePixels(value);
      }
      for (const match of value.matchAll(URL_REFERENCE)) node.refs.push(match[1]!);
    }
    open.at(-1)!.children.push(node);
    if (!rawAttributes!.trimEnd().endsWith("/")) {
      if (open.length > 256) return false;
      open.push(node);
    }
  }

  let pixels = 0;
  const costs = new Map<SvgNode, number>();
  const costOf = (node: SvgNode, depth: number): number => {
    const known = costs.get(node);
    if (known !== undefined) return known;
    if (depth > 512) return Number.POSITIVE_INFINITY;
    costs.set(node, 0); // A part that refers to itself is not drawn again.
    pixels += node.pixels;
    let cost = 1;
    if (LAYERS.has(node.name)) cost = LAYER_COST;
    else if (/^fe[A-Z]/.test(node.name)) {
      cost = SLOW_FILTER_STEP_COSTS[node.name] ?? FILTER_STEP_COST;
    } else if (node.pixels > 0) cost = LAYER_COST;
    // A gradient is prepared once, however many shapes it fills.
    if (!/Gradient$/.test(node.name)) {
      for (const child of node.children) cost += costOf(child, depth + 1);
      for (const ref of node.refs) {
        const target = byId.get(ref);
        if (target) cost += costOf(target, depth + 1);
      }
    }
    costs.set(node, cost);
    return cost;
  };
  return costOf(root, 0) <= MAX_SVG_COST && pixels <= MAX_PIXELS;
}

/** Whether the icon renderer can draw an image within bounds. */
export function isDrawableImage(type: string, bytes: Buffer): boolean {
  const pixels = bitmapPixels(bytes);
  if (pixels !== null) return pixels > 0 && pixels <= MAX_PIXELS;
  return type === "image/svg+xml" && isDrawableSvg(bytes.toString("utf8"));
}
