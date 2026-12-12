/**
 * When a hand-built popover should close: Escape, or a press outside it.
 * `container` holds both the trigger and the panel, so the trigger's own
 * click keeps toggling.
 */
export function shouldDismiss(
  event: { type: string; key?: string; target: unknown },
  container: { contains(node: Node | null): boolean } | null,
): boolean {
  if (event.type === "keydown") return event.key === "Escape";
  if (!container) return false;
  return !container.contains(event.target as Node | null);
}
