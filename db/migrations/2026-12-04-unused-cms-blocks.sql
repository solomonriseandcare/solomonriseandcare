-- =============================================================================
-- SRCA migration: remove 35 website text blocks that no page shows any more
-- =============================================================================
-- The project page's goals, check-in plan, recent check-ins, stories heading and
-- business section, Our impact's "How we count this" words, the University page's
-- partnership-form heading and the About page's "Based in" line left the public site
-- (DECISIONS §49). Their declarations stayed in src/content/pages/*.js, so the Website
-- editor still offered them under "Not shown on the page" and editors could change and
-- publish words that appear nowhere (final sweep LC-1). The declarations are removed in
-- the same commit as this file; this file removes their rows, which syncRegistry keeps
-- on purpose (a renamed key keeps its history) and warned about at every boot.
--
-- Their versions go with them (content_versions.block_id ... on delete cascade). Nothing
-- else points at a content block. Apply it with the runner, after
-- 2026-12-03-users-last-seen-updated-at.sql:
--
--   node scripts/db-init.mjs --migrate db/migrations/2026-12-04-unused-cms-blocks.sql
--
-- Data only, no structure: on a database built from db/schema.sql the rows don't exist
-- yet (the app inserts declared blocks at boot), so it deletes nothing there
-- (tests/api/db-migrate.test.js). Safe before or after deploying: the app at this commit
-- never reads these keys, and an older app would only re-create them with their default
-- words at its next boot. Safe to run again by hand (psql): a second run deletes nothing.

begin;
set local role srca_owner;
-- Deleting a block locks its row; give up quickly rather than queue behind an editor's
-- save. Nothing is changed then; run it again.
set local lock_timeout = '2s';

do $$
begin
  if to_regclass('public.content_blocks') is null then
    raise exception 'This is not an initialised SRCA database (content_blocks is missing).';
  end if;
end;
$$;

delete from content_blocks
 where key in (
   -- Project pages (src/content/pages/project.js)
   'project.goals.heading', 'project.goals.empty',
   'project.plan.heading', 'project.plan.intro', 'project.plan.empty',
   'project.plan.once_start', 'project.plan.once_after',
   'project.plan.weekly', 'project.plan.weekly_n',
   'project.plan.monthly', 'project.plan.monthly_n',
   'project.plan.yearly', 'project.plan.yearly_n',
   'project.plan.with', 'project.plan.and',
   'project.plan.photo', 'project.plan.photos', 'project.plan.report',
   'project.checkins.heading', 'project.checkins.due', 'project.checkins.done',
   'project.checkins.overdue', 'project.checkins.empty',
   'project.stories.heading',
   'project.business.heading', 'project.business.link',
   -- Our impact (src/content/pages/impact.js)
   'impact.results.how_we_count', 'impact.results.definition_label',
   'impact.results.counting_rule_label', 'impact.results.based_on', 'impact.results.based_on_one',
   -- University project board (src/content/pages/universities.js)
   'universities.form.heading', 'universities.form.intro',
   -- About (src/content/pages/about.js)
   'about.facts.location_label', 'about.facts.location'
 );

commit;
