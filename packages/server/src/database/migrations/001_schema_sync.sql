-- Brings an existing database in line with the current table definitions (tables/*.sql).
-- Safe to run more than once. Fresh databases created by `yarn seed` already have all of this.
-- Production was created before several of these existed, so they're all included here.

-- 0. Changes to tables/*.sql that were never applied to existing databases:
--    email_codes.attempts is read on every signup (without it, verifying the code fails), and the
--    lookup indexes for comments and ratings.
ALTER TABLE email_codes ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_comments_page_toplevel
  ON comments (page_id, created_at DESC) WHERE in_reply_to IS NULL;
CREATE INDEX IF NOT EXISTS idx_comments_in_reply_to ON comments (in_reply_to);
CREATE INDEX IF NOT EXISTS idx_ratings_comment_id ON ratings (comment_id);
CREATE INDEX IF NOT EXISTS idx_ratings_page_id ON ratings (page_id);

-- 1. Page URLs: public slugs are unique among published public pages; private URLs are unique
--    per author (two people can both have /alice/notes and /bob/notes).
DROP INDEX IF EXISTS idx_pages_url;
CREATE UNIQUE INDEX IF NOT EXISTS idx_pages_public_url ON pages (url)
  WHERE type_id = 2 AND status_id = 1;
CREATE UNIQUE INDEX IF NOT EXISTS idx_pages_private_url ON pages (user_id, url)
  WHERE type_id = 1 AND status_id = 1;

-- 2. Ratings: remove duplicates created by concurrent clicks (keeping the newest), then
--    enforce one rating per user per page / comment.
DELETE FROM ratings older
  USING ratings newer
  WHERE older.page_id IS NOT NULL
    AND older.page_id = newer.page_id
    AND older.user_id = newer.user_id
    AND older.id < newer.id;
DELETE FROM ratings older
  USING ratings newer
  WHERE older.comment_id IS NOT NULL
    AND older.comment_id = newer.comment_id
    AND older.user_id = newer.user_id
    AND older.id < newer.id;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ratings_user_page ON ratings (user_id, page_id)
  WHERE page_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_ratings_user_comment ON ratings (user_id, comment_id)
  WHERE comment_id IS NOT NULL;

-- 3. Case-insensitive usernames. If accounts already differ only by case this can't be
--    enforced automatically: the migration stops with an error listing them (the runner uses
--    a transaction, so nothing above is applied either) and can be re-run once they're renamed.
DO $$
DECLARE
  dupes TEXT;
BEGIN
  SELECT string_agg(lname, ', ') INTO dupes
    FROM (SELECT LOWER(username) AS lname FROM users GROUP BY LOWER(username) HAVING COUNT(*) > 1) d;
  IF dupes IS NULL THEN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username));
  ELSE
    RAISE EXCEPTION 'Usernames that differ only by case must be resolved first: %', dupes;
  END IF;
END $$;
