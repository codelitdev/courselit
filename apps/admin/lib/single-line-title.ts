/** A title is one line: pasted line breaks become spaces. */
export function singleLineTitle(value: string): string {
  return value.replace(/\s*[\r\n]+\s*/g, " ");
}

/** Whether a key press in a title should move on to the body instead. */
export function isTitleEnter(event: {
  key: string;
  shiftKey?: boolean;
  isComposing?: boolean;
}): boolean {
  return event.key === "Enter" && !event.isComposing;
}
