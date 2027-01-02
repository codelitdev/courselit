/**
 * Reads tags out of a SCORM manifest in one pass over the text. Manifests come
 * from many authoring tools and aren't always well-formed XML, so tags are
 * matched loosely by name, in any case.
 */

export type ManifestTag = { attributes: string; end: number };

/** The next `<name …>` at or after `from`, or null. */
export function nextTag(manifest: string, name: string, from = 0): ManifestTag | null {
  const opening = new RegExp(`<${name}\\b`, "gi");
  opening.lastIndex = from;
  const match = opening.exec(manifest);
  if (!match) return null;
  const close = manifest.indexOf(">", opening.lastIndex);
  if (close === -1) return null;
  return { attributes: manifest.slice(opening.lastIndex, close), end: close + 1 };
}

/** The attributes of every `<name …>` tag, in order. */
export function* tagAttributes(manifest: string, name: string): Generator<string> {
  let tag = nextTag(manifest, name);
  while (tag) {
    yield tag.attributes;
    tag = nextTag(manifest, name, tag.end);
  }
}

function stripTags(value: string): string {
  let text = "";
  let position = 0;
  for (;;) {
    const open = value.indexOf("<", position);
    const close = open === -1 ? -1 : value.indexOf(">", open + 2);
    if (close === -1) return text + value.slice(position);
    text += value.slice(position, open);
    position = close + 1;
  }
}

/** The title of the first organization, or null when it has none. */
export function organizationTitle(manifest: string): string | null {
  const organization = nextTag(manifest, "organization");
  const title = organization && nextTag(manifest, "title", organization.end);
  if (!title) return null;
  const closing = /<\/title>/gi;
  closing.lastIndex = title.end;
  const close = closing.exec(manifest);
  if (!close) return null;
  return stripTags(manifest.slice(title.end, close.index)).trim() || null;
}

/**
 * The attributes of each objective declared by the item whose opening tag ends
 * at `itemEnd`. Manifests name them with or without a namespace prefix.
 */
export function itemObjectives(manifest: string, itemEnd: number): string[] {
  const boundary = /<\/?item\b/gi;
  boundary.lastIndex = itemEnd;
  const own = manifest.slice(itemEnd, boundary.exec(manifest)?.index);
  return [...tagAttributes(own, "(?:\\w+:)?(?:primaryObjective|objective)")];
}

/** Whether the manifest is SCORM 2004, from its namespaces or schema version. */
export function isScorm2004(manifest: string): boolean {
  if (/adlcp_v1p3|adlseq_v1p3|adlnav_v1p3|imsss/i.test(manifest)) return true;
  const schemaVersion = /schemaversion/gi;
  // Positions only move forward, so nothing is scanned twice.
  let textEnd = -1;
  let year = -1;
  for (;;) {
    const match = schemaVersion.exec(manifest);
    if (!match) return false;
    const close = manifest.indexOf(">", schemaVersion.lastIndex);
    if (close === -1) return false;
    const textStart = close + 1;
    if (year < textStart) {
      year = manifest.indexOf("2004", textStart);
      if (year === -1) return false;
    }
    if (textEnd < textStart) {
      const open = manifest.indexOf("<", textStart);
      textEnd = open === -1 ? manifest.length : open;
    }
    if (year < textEnd) return true;
    schemaVersion.lastIndex = textStart;
  }
}
