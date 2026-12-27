import { Resources } from "@/components/resources";
import { DOCS_LINKS, type DocsArea, docsUrl } from "@/lib/docs-links";

/** The help articles for one admin screen, shown at its end. */
export function DocsResources({ area }: { area: DocsArea }) {
  return (
    <Resources
      links={DOCS_LINKS[area].map((link) => ({
        href: docsUrl(link.path),
        text: link.text,
      }))}
    />
  );
}
