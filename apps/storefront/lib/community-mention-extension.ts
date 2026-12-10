import { defineProfile } from "@frontlit/text-editor/blocks";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { findMentionQuery } from "./community-mentions";
import { COMMUNITY_TEXT_BASE } from "./community-text-profile";

/** The name being typed after `@`, where it is, and where to show the picker. */
export type ActiveMentionQuery = {
  query: string;
  from: number;
  to: number;
  view: EditorView;
  rect: { left: number; top: number; bottom: number };
};

/** How the editor talks to the @ picker shown next to it. */
export type MentionPickerController = {
  /** The name being typed changed, or (null) there is none. */
  onQuery(query: ActiveMentionQuery | null): void;
  /** A key pressed while a name is being typed; true when the picker used it. */
  onKeyDown(key: string): boolean;
};

const PICKER_KEYS = new Set(["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"]);

function activeQuery(view: EditorView): ActiveMentionQuery | null {
  const { selection } = view.state;
  if (!selection.empty || !view.hasFocus()) return null;
  const $from = selection.$from;
  if (!$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  // Not inside a link (an existing mention included) or inline code.
  if (
    $from.marks().some((mark) => mark.type.name === "link" || mark.type.name === "code")
  ) {
    return null;
  }
  const textBefore = $from.parent.textBetween(
    Math.max(0, $from.parentOffset - 60),
    $from.parentOffset,
    undefined,
    "￼",
  );
  const found = findMentionQuery(textBefore);
  if (!found) return null;
  const from = $from.pos - found.length;
  const coords = view.coordsAtPos(from);
  return {
    query: found.query,
    from,
    to: $from.pos,
    view,
    rect: { left: coords.left, top: coords.top, bottom: coords.bottom },
  };
}

/**
 * Watches for `@name` before the caret and hands it to the picker, which
 * then gets the arrow keys, Enter, Tab and Escape.
 */
export function createMentionExtension(controller: MentionPickerController) {
  const key = new PluginKey("communityMentions");
  return Extension.create({
    name: "communityMentions",
    // Ahead of Enter in lists and the `/` menu.
    priority: 1000,
    addProseMirrorPlugins() {
      let active = false;
      const report = (view: EditorView) => {
        const query = activeQuery(view);
        active = Boolean(query);
        controller.onQuery(query);
      };
      return [
        new Plugin({
          key,
          view: (view) => {
            report(view);
            return {
              update: report,
              destroy: () => controller.onQuery(null),
            };
          },
          props: {
            handleKeyDown: (_view, event) => {
              if (!active || !PICKER_KEYS.has(event.key)) return false;
              if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) {
                return false;
              }
              return controller.onKeyDown(event.key);
            },
            handleDOMEvents: {
              focus: (view) => {
                report(view);
                return false;
              },
              blur: () => {
                active = false;
                controller.onQuery(null);
                return false;
              },
            },
          },
        }),
      ];
    },
  });
}

/**
 * The community text profile with the @ picker. The picker rides on a block
 * with no content of its own: the editor library takes host extensions only
 * as blocks, and this one never appears in a document or the insert menu.
 */
export function communityMentionProfile(controller: MentionPickerController) {
  return defineProfile({
    base: COMMUNITY_TEXT_BASE,
    blocks: [
      {
        name: "communityMentions",
        attrs: {},
        extension: () => createMentionExtension(controller),
        docs: {
          summary: "Type @ and a name to mention someone in the community.",
          example: "",
        },
      },
    ],
  });
}
