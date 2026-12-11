CREATE TABLE "community_activity_days" (
	"school_id" uuid NOT NULL,
	"school_account_id" uuid NOT NULL,
	"day" date NOT NULL,
	CONSTRAINT "community_activity_days_pk" PRIMARY KEY("school_id","day","school_account_id")
);
--> statement-breakpoint
CREATE TABLE "community_membership_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"school_id" uuid NOT NULL,
	"community_id" text NOT NULL,
	"membership_id" uuid NOT NULL,
	"school_account_id" uuid,
	"plan_id" text,
	"change" text NOT NULL,
	"status" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	CONSTRAINT "community_membership_changes_change_check" CHECK ("community_membership_changes"."change" IN ('joined', 'left'))
);
--> statement-breakpoint
ALTER TABLE "community_reactions" ADD COLUMN "created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "community_activity_days" ADD CONSTRAINT "community_activity_days_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_activity_days" ADD CONSTRAINT "community_activity_days_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_membership_changes" ADD CONSTRAINT "community_membership_changes_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_membership_changes" ADD CONSTRAINT "community_membership_changes_school_account_id_school_accounts_id_fk" FOREIGN KEY ("school_account_id") REFERENCES "public"."school_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_membership_changes_school_date_idx" ON "community_membership_changes" USING btree ("school_id","community_id","occurred_at");--> statement-breakpoint
CREATE INDEX "community_comments_community_created_idx" ON "community_comments" USING btree ("community_id","created_at");--> statement-breakpoint
CREATE INDEX "learner_memberships_entity_lookup_idx" ON "learner_memberships" USING btree ("school_id","entity_type","entity_id","status");--> statement-breakpoint
-- Community analytics (issue #989). Triggers keep two small history tables
-- complete whichever code path writes: the days each school account was active
-- in the community, and every time a community membership started or stopped
-- giving access. See src/community-analytics.ts.
CREATE OR REPLACE FUNCTION community_activity_day(p_school uuid, p_account uuid, p_at timestamptz) RETURNS void
LANGUAGE sql AS $fn$
  INSERT INTO community_activity_days (school_id, school_account_id, day)
  SELECT p_school, p_account, (p_at AT TIME ZONE 'UTC')::date
  WHERE p_school IS NOT NULL AND p_account IS NOT NULL AND p_at IS NOT NULL
  ON CONFLICT DO NOTHING;
$fn$;--> statement-breakpoint
-- Posts, comments and reactions: the day they were made.
CREATE OR REPLACE FUNCTION community_activity_on_create() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM community_activity_day(NEW.school_id, NEW.school_account_id, NEW.created_at);
  RETURN NEW;
END;
$fn$;--> statement-breakpoint
-- Feed visits keep only the latest visit per feed; each one is a day's activity.
CREATE OR REPLACE FUNCTION community_activity_on_feed_visit() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM community_activity_day(NEW.school_id, NEW.school_account_id, NEW.seen_at);
  RETURN NEW;
END;
$fn$;--> statement-breakpoint
-- Signing in to the school (an account's last seen).
CREATE OR REPLACE FUNCTION community_activity_on_last_active() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM community_activity_day(NEW.school_id, NEW.id, NEW.last_active_at);
  RETURN NEW;
END;
$fn$;--> statement-breakpoint
-- A membership gives access while active, payment failed (its grace period)
-- or paused. Gaining access is a join; losing it (expired, banned, rejected) a
-- leave.
CREATE OR REPLACE FUNCTION community_membership_change() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  had_access boolean := false;
  has_access boolean;
BEGIN
  IF NEW.entity_type <> 'community' OR NEW.is_included_in_plan THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
      RETURN NEW;
    END IF;
    had_access := OLD.status IN ('active', 'payment_failed', 'paused');
  END IF;
  has_access := NEW.status IN ('active', 'payment_failed', 'paused');
  IF has_access = had_access THEN
    RETURN NEW;
  END IF;
  INSERT INTO community_membership_changes
    (school_id, community_id, membership_id, school_account_id, plan_id, change, status, occurred_at)
  VALUES (
    NEW.school_id, NEW.entity_id, NEW.id, NEW.school_account_id, NEW.payment_plan_id,
    CASE WHEN has_access THEN 'joined' ELSE 'left' END, NEW.status,
    CASE WHEN TG_OP = 'INSERT' THEN NEW.created_at ELSE NEW.updated_at END
  );
  RETURN NEW;
END;
$fn$;--> statement-breakpoint
CREATE TRIGGER community_posts_activity AFTER INSERT ON community_posts
  FOR EACH ROW EXECUTE FUNCTION community_activity_on_create();--> statement-breakpoint
CREATE TRIGGER community_comments_activity AFTER INSERT ON community_comments
  FOR EACH ROW EXECUTE FUNCTION community_activity_on_create();--> statement-breakpoint
CREATE TRIGGER community_reactions_activity AFTER INSERT ON community_reactions
  FOR EACH ROW EXECUTE FUNCTION community_activity_on_create();--> statement-breakpoint
CREATE TRIGGER space_feed_visits_activity AFTER INSERT OR UPDATE OF seen_at ON space_feed_visits
  FOR EACH ROW EXECUTE FUNCTION community_activity_on_feed_visit();--> statement-breakpoint
CREATE TRIGGER school_accounts_activity AFTER INSERT OR UPDATE OF last_active_at ON school_accounts
  FOR EACH ROW EXECUTE FUNCTION community_activity_on_last_active();--> statement-breakpoint
CREATE TRIGGER learner_memberships_community_change AFTER INSERT OR UPDATE OF status ON learner_memberships
  FOR EACH ROW EXECUTE FUNCTION community_membership_change();--> statement-breakpoint
-- Backfill from what was already recorded. Feed visits and sign-ins keep only
-- the latest, so older activity days come from posts and comments alone.
INSERT INTO community_activity_days (school_id, school_account_id, day)
SELECT school_id, school_account_id, (created_at AT TIME ZONE 'UTC')::date FROM community_posts WHERE school_account_id IS NOT NULL
UNION
SELECT school_id, school_account_id, (created_at AT TIME ZONE 'UTC')::date FROM community_comments WHERE school_account_id IS NOT NULL
UNION
SELECT school_id, school_account_id, (seen_at AT TIME ZONE 'UTC')::date FROM space_feed_visits
UNION
SELECT school_id, id, (last_active_at AT TIME ZONE 'UTC')::date FROM school_accounts WHERE last_active_at IS NOT NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Every community membership that ever gave access joined when it was created;
-- one that has since ended left when it was last changed.
INSERT INTO community_membership_changes
  (school_id, community_id, membership_id, school_account_id, plan_id, change, status, occurred_at)
SELECT school_id, entity_id, id, school_account_id, payment_plan_id, 'joined', 'active', created_at
FROM learner_memberships
WHERE entity_type = 'community' AND is_included_in_plan = false
  AND status IN ('active', 'payment_failed', 'paused', 'expired', 'banned');--> statement-breakpoint
INSERT INTO community_membership_changes
  (school_id, community_id, membership_id, school_account_id, plan_id, change, status, occurred_at)
SELECT school_id, entity_id, id, school_account_id, payment_plan_id, 'left', status, updated_at
FROM learner_memberships
WHERE entity_type = 'community' AND is_included_in_plan = false
  AND status IN ('expired', 'banned');