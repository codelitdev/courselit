import {
  type MessageFormatElement,
  parse,
  TYPE,
} from "@formatjs/icu-messageformat-parser";

/** Shared by the catalogue test and the draft script; not exported. */

type MessageTree = { [key: string]: string | MessageTree };

/** `{ common: { close: "Close" } }` → `{ "common.close": "Close" }`. */
export function flattenMessages(tree: MessageTree, prefix = ""): Map<string, string> {
  const flat = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") flat.set(path, value);
    else
      for (const [nested, text] of flattenMessages(value, path)) flat.set(nested, text);
  }
  return flat;
}

/** Builds a tree from flat keys, in the order of `orderFrom` (the English tree). */
export function unflattenMessages(
  flat: Map<string, string>,
  orderFrom: MessageTree,
): MessageTree {
  const build = (source: MessageTree, prefix: string): MessageTree => {
    const tree: MessageTree = {};
    for (const [key, value] of Object.entries(source)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (typeof value === "string") {
        const text = flat.get(path);
        if (text !== undefined) tree[key] = text;
      } else {
        const child = build(value, path);
        if (Object.keys(child).length > 0) tree[key] = child;
      }
    }
    return tree;
  };
  return build(orderFrom, "");
}

export type MessageShape = { arguments: string[]; tags: string[] };

/** The argument and tag names a message uses. Throws if it is not valid ICU. */
export function messageShape(message: string): MessageShape {
  const args = new Set<string>();
  const tags = new Set<string>();
  const walk = (elements: MessageFormatElement[]) => {
    for (const element of elements) {
      switch (element.type) {
        case TYPE.argument:
        case TYPE.number:
        case TYPE.date:
        case TYPE.time:
          args.add(element.value);
          break;
        case TYPE.select:
        case TYPE.plural:
          args.add(element.value);
          for (const option of Object.values(element.options)) walk(option.value);
          break;
        case TYPE.tag:
          tags.add(element.value);
          walk(element.children);
          break;
      }
    }
  };
  walk(parse(message));
  return { arguments: [...args].sort(), tags: [...tags].sort() };
}

/** Why a translation does not fit its English source, or null when it does. */
export function translationProblem(english: string, translated: string): string | null {
  let translatedShape: MessageShape;
  try {
    translatedShape = messageShape(translated);
  } catch (error) {
    return `not valid ICU: ${(error as Error).message}`;
  }
  const englishShape = messageShape(english);
  if (englishShape.arguments.join() !== translatedShape.arguments.join()) {
    return `arguments {${translatedShape.arguments.join(", ")}} should be {${englishShape.arguments.join(", ")}}`;
  }
  if (englishShape.tags.join() !== translatedShape.tags.join()) {
    return `tags <${translatedShape.tags.join(", ")}> should be <${englishShape.tags.join(", ")}>`;
  }
  return null;
}
