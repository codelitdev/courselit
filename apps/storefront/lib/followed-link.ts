type LinkClick = {
  target: EventTarget | null;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

/** Whether a click opens a link in this tab, rather than a new one or nothing. */
export function opensLinkHere(event: LinkClick): boolean {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const link = (event.target as Element | null)?.closest?.("a[href]");
  return Boolean(link) && link?.getAttribute("target") !== "_blank";
}
