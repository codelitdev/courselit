import {
  isUnlistedProductPath,
  notFoundMarkdown,
  renderMarkdown,
} from "@/lib/agent-markdown";

/** Markdown for AI agents. proxy.ts rewrites `<path>.md` and
 * `Accept: text/markdown` requests here. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ schoolId: string; path?: string[] }> },
) {
  const { schoolId, path: segments = [] } = await context.params;
  const path = `/${segments.join("/")}`;
  const [markdown, unlisted] = await Promise.all([
    renderMarkdown(schoolId, path),
    isUnlistedProductPath(schoolId, path),
  ]);
  const headers = {
    "content-type": "text/markdown; charset=utf-8",
    ...(unlisted ? { "x-robots-tag": "noindex, nofollow" } : {}),
  };
  return markdown
    ? new Response(markdown, { headers })
    : new Response(notFoundMarkdown(path), { status: 404, headers });
}
