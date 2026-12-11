-- The words of a community post or comment body, for full-text search. Bodies
-- are the editor's JSON document (older ones are plain text); only the "text"
-- strings are words, not node types or link targets. Mirrors
-- communitySearchText in src/community-search.ts.
CREATE OR REPLACE FUNCTION community_search_text(content text) RETURNS text
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $fn$
DECLARE
  doc jsonb;
BEGIN
  IF content IS NULL THEN
    RETURN '';
  END IF;
  IF left(ltrim(content), 1) NOT IN ('{', '[') THEN
    RETURN content;
  END IF;
  BEGIN
    doc := content::jsonb;
  EXCEPTION WHEN others THEN
    RETURN content;
  END;
  RETURN coalesce(
    (
      SELECT string_agg(value #>> '{}', ' ')
      FROM jsonb_path_query(doc, 'strict $.**.text ? (@.type() == "string")') AS t(value)
    ),
    ''
  );
END;
$fn$;--> statement-breakpoint
CREATE INDEX "community_comments_search_idx" ON "community_comments" USING gin (to_tsvector('simple', community_search_text("content")));--> statement-breakpoint
CREATE INDEX "community_posts_search_idx" ON "community_posts" USING gin (to_tsvector('simple', "title" || ' ' || community_search_text("content")));
