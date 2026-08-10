-- Per-token NFT image resolution.
--
-- nft_tokens.image_url has existed since 2026-08-07 as a "per-token
-- override" but nothing ever populated it — so a collection with unique
-- art per token rendered the SAME collection cover on every card in our
-- own UI, while external marketplaces reading tokenURI showed the real
-- art. These columns let the indexer resolve tokenURI -> JSON -> .image
-- into image_url as a background pass, with enough bookkeeping to avoid
-- hammering a dead IPFS pin forever.
--
-- metadata_attempts / metadata_last_attempt_at: retry budget. A token
-- whose metadata is genuinely unreachable (unpinned CID, malformed JSON)
-- must not be retried every poll cycle for eternity — the resolver skips
-- anything already at the attempt ceiling, and backs off between tries.
-- metadata_resolved_at being non-null is the "done, don't touch" marker;
-- image_url alone can't serve that role, since a legitimately absent
-- image field also resolves to null.
alter table public.nft_tokens
  add column if not exists metadata_attempts smallint not null default 0,
  add column if not exists metadata_last_attempt_at timestamptz,
  add column if not exists metadata_resolved_at timestamptz;

-- The resolver's own work queue: unresolved tokens, oldest attempt first.
create index if not exists nft_tokens_metadata_pending_idx
  on public.nft_tokens (metadata_last_attempt_at nulls first)
  where metadata_resolved_at is null;

-- A creator calling setBaseURI (delayed reveal, or fixing a wrong CID —
-- see contracts/LaunchNFT.sol) invalidates every already-resolved image
-- in that collection. The indexer resets these three columns for the
-- affected collection so the resolver picks them all up again; no schema
-- support needed for that beyond the columns themselves.

notify pgrst, 'reload schema';
