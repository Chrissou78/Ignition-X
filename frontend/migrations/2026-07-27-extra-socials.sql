-- Extra (optional) social links per launch, beyond the five fixed slots the
-- on-chain TokenInfo.socials struct carries. Stored off-chain because the
-- struct can't gain fields without redeploying LaunchToken, and existing
-- tokens could never be backfilled on-chain.
--
-- Shape: [{ "platform": "tiktok", "url": "https://..." }, ...]
alter table launch_metadata
  add column if not exists extra_socials jsonb not null default '[]'::jsonb;
