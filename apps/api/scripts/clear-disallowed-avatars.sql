-- Clears school accounts' and CourseLit users' own pictures whose address isn't one CourseLit stores
-- today: a file on a host the media library uses (current uploads and files
-- moved from v0) or a Google account picture. See src/account-images.ts.
--
-- It ends with ROLLBACK, so running it as is only reports what it would do.
-- Read the counts, then change ROLLBACK to COMMIT to apply it.
BEGIN;

CREATE TEMP TABLE media_hosts ON COMMIT DROP AS
SELECT DISTINCT substring(lower(canonical_url) FROM '^https?://([^/?#]+)') AS host
FROM media;

CREATE TEMP TABLE disallowed_avatars ON COMMIT DROP AS
WITH avatars AS (
  SELECT
    id,
    school_id,
    -- Some older rows hold the address alone.
    CASE jsonb_typeof(avatar) WHEN 'string' THEN avatar #>> '{}' ELSE avatar ->> 'url' END AS url
  FROM school_accounts
  WHERE avatar IS NOT NULL AND jsonb_typeof(avatar) <> 'null'
)
SELECT id, school_id, url
FROM avatars
WHERE url IS NOT NULL
  AND url !~* '^https://lh[0-9]+\.googleusercontent\.com/'
  AND NOT EXISTS (
    SELECT 1 FROM media_hosts
    WHERE host = substring(lower(avatars.url) FROM '^https?://([^/?#]+)')
  );

CREATE TEMP TABLE disallowed_user_images ON COMMIT DROP AS
SELECT id, image AS url
FROM "user"
WHERE coalesce(image, '') <> ''
  AND image !~* '^https://lh[0-9]+\.googleusercontent\.com/'
  AND NOT EXISTS (
    SELECT 1 FROM media_hosts
    WHERE host = substring(lower(image) FROM '^https?://([^/?#]+)')
  );

-- The affected rows, by the address's scheme and host.
SELECT
  coalesce(substring(lower(url) FROM '^https?://[^/?#]+'), split_part(url, ':', 1) || ':') AS address,
  count(*) AS accounts,
  count(DISTINCT school_id) AS schools
FROM disallowed_avatars
GROUP BY 1
ORDER BY 2 DESC;

SELECT
  coalesce(substring(lower(url) FROM '^https?://[^/?#]+'), split_part(url, ':', 1) || ':') AS address,
  count(*) AS users
FROM disallowed_user_images
GROUP BY 1
ORDER BY 2 DESC;

UPDATE school_accounts
SET avatar = NULL, updated_at = now()
WHERE id IN (SELECT id FROM disallowed_avatars);

UPDATE "user"
SET image = NULL, updated_at = now()
WHERE id IN (SELECT id FROM disallowed_user_images);

ROLLBACK;
