import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import * as schema from "./db/schema/index.js";
import type { AppDb } from "./types.js";

/**
 * Community search: Postgres full-text search over post titles, post bodies
 * and comments. It uses the `simple` configuration, which lower-cases words
 * without language-specific stemming or stop words, so it works the same for
 * every learner language. Each searched word also matches longer words it
 * starts ("shade" finds "shaders"). The expressions below match the GIN
 * indexes in drizzle/0010_community_search.sql, so Postgres can use them.
 */

export type CommunitySearchSort = "relevance" | "newest";

export type CommunitySearchHit = {
  postId: string;
  /** The best matching comment, when the post's own title and body don't match. */
  commentId: string | null;
};

const postVector = sql`to_tsvector('simple', ${schema.communityPosts.title} || ' ' || community_search_text(${schema.communityPosts.content}))`;
const commentVector = sql`to_tsvector('simple', community_search_text(${schema.communityComments.content}))`;

/**
 * The query, in `websearch_to_tsquery` syntax (quoted phrases, `-word`, `or`),
 * with every word turned into a prefix match.
 */
function searchQuery(text: string): SQL {
  return sql`to_tsquery('simple', regexp_replace(websearch_to_tsquery('simple', ${text})::text, ${"'(\\s|$)"}, ${"':*\\1"}, 'g'))`;
}

/** True when the text has a word to search for; punctuation alone finds nothing. */
export function hasSearchWords(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

export function encodeSearchCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), "utf8").toString("base64url");
}

/** The offset a search cursor points at, or null when it isn't one. */
export function decodeSearchCursor(value: string | undefined): number | null {
  if (value === undefined) return 0;
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    );
    const offset = (parsed as { offset?: unknown } | null)?.offset;
    return typeof offset === "number" && Number.isInteger(offset) && offset >= 0
      ? offset
      : null;
  } catch {
    return null;
  }
}

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) return result as Array<Record<string, unknown>>;
  return ((result as { rows?: unknown[] }).rows ?? []) as Array<
    Record<string, unknown>
  >;
}

/**
 * Posts whose title, body or (not deleted) comments match the text, one hit
 * per post, best first or newest post first. Returns up to `limit + 1` hits
 * from `offset`, so the caller can tell whether there is another page.
 *
 * `spaceIds` limits the search to posts in those spaces (an empty list finds
 * nothing); leave it out to search every space. `authorAccountId` keeps only
 * posts and comments written by that school account.
 */
export async function searchCommunityPosts(
  db: AppDb,
  options: {
    schoolId: string;
    text: string;
    communityId?: string;
    spaceIds?: readonly string[];
    authorAccountId?: string;
    sort: CommunitySearchSort;
    offset: number;
    limit: number;
  },
): Promise<CommunitySearchHit[]> {
  if (!hasSearchWords(options.text)) return [];
  if (options.spaceIds && options.spaceIds.length === 0) return [];
  const posts = schema.communityPosts;
  const comments = schema.communityComments;
  const postScope = [
    eq(posts.schoolId, options.schoolId),
    isNull(posts.deletedAt),
    ...(options.communityId ? [eq(posts.communityId, options.communityId)] : []),
    ...(options.spaceIds ? [inArray(posts.spaceId, [...options.spaceIds])] : []),
  ];
  const query = searchQuery(options.text);
  const postWhere = and(
    ...postScope,
    ...(options.authorAccountId
      ? [eq(posts.schoolAccountId, options.authorAccountId)]
      : []),
    sql`${postVector} @@ search_query.query`,
  );
  const commentWhere = and(
    eq(comments.schoolId, options.schoolId),
    isNull(comments.deletedAt),
    ...postScope,
    ...(options.authorAccountId
      ? [eq(comments.schoolAccountId, options.authorAccountId)]
      : []),
    sql`${commentVector} @@ search_query.query`,
  );
  const order =
    options.sort === "relevance"
      ? sql`best.score DESC, best.post_created_at DESC, best.post_id DESC`
      : sql`best.post_created_at DESC, best.post_id DESC`;
  const result = await db.execute(sql`
    WITH search_query AS (SELECT ${query} AS query),
    hits AS (
      SELECT ${posts.id} AS post_id, NULL::uuid AS comment_id,
        ts_rank(${postVector}, search_query.query) AS rank,
        ${posts.createdAt} AS matched_at, ${posts.createdAt} AS post_created_at
      FROM ${posts}, search_query
      WHERE ${postWhere}
      UNION ALL
      SELECT ${comments.postId}, ${comments.id},
        ts_rank(${commentVector}, search_query.query),
        ${comments.createdAt}, ${posts.createdAt}
      FROM ${comments}
      INNER JOIN ${posts} ON ${posts.id} = ${comments.postId}
      CROSS JOIN search_query
      WHERE ${commentWhere}
    ),
    best AS (
      SELECT DISTINCT ON (post_id) post_id, comment_id, post_created_at,
        max(rank) OVER (PARTITION BY post_id) AS score
      FROM hits
      ORDER BY post_id, (comment_id IS NULL) DESC, rank DESC, matched_at DESC
    )
    SELECT best.post_id, best.comment_id FROM best
    ORDER BY ${order}
    LIMIT ${options.limit + 1} OFFSET ${options.offset}
  `);
  return rowsOf(result).map((row) => ({
    postId: String(row.post_id),
    commentId: row.comment_id == null ? null : String(row.comment_id),
  }));
}
