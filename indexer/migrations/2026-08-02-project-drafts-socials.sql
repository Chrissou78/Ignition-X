-- Socials collected during the Launch Wizard's addons step, persisted as
-- the user types them rather than only living in wizard client state — so
-- the generated project website (launch.hoodxchange.com/<slug>) can show
-- real social links even for an in-progress (not-yet-launched) draft.
alter table public.project_drafts
  add column if not exists website_url text,
  add column if not exists twitter_url text,
  add column if not exists telegram_url text,
  add column if not exists discord_url text;
