-- TokenLocker V2: token_locks holds both lockers' locks. Additive; run by the operator.
-- Before running, read the current keys (they were created outside the repo's migrations):
--   select conname, contype, pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.token_locks'::regclass;
-- The block below drops only a UNIQUE constraint or unique index on exactly (chain_id, lock_id); if the
-- PRIMARY KEY is (chain_id, lock_id), stop and tell the developer (the plan assumes it is not).
set lock_timeout = '5s';

begin;

alter table public.token_locks add column if not exists locker text;
-- Every row so far is the current locker's; chain 2 is Robinhood Chain mainnet, chain 1 the testnet.
update public.token_locks set locker = '0x6c4365dBBAdc7dd4148603Df027d1C1EdC0fE2EF' where locker is null and chain_id = 2;
update public.token_locks set locker = '0xb29382ba9208056bf9b2F64F64d5A7E1b0C24fC9' where locker is null and chain_id = 1;
alter table public.token_locks alter column locker set not null;

alter table public.token_locks add column if not exists rewards_claimed jsonb not null default '{}'::jsonb;

do $$
declare r record;
begin
  for r in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.token_locks'::regclass
      and con.contype = 'u'
      and (select array_agg(a.attname::text order by a.attname::text)
           from pg_attribute a
           where a.attrelid = con.conrelid and a.attnum = any(con.conkey)) = array['chain_id', 'lock_id']
  loop
    execute format('alter table public.token_locks drop constraint %I', r.conname);
  end loop;
  for r in
    select i.relname
    from pg_index x
    join pg_class i on i.oid = x.indexrelid
    where x.indrelid = 'public.token_locks'::regclass
      and x.indisunique and not x.indisprimary
      and (select array_agg(a.attname::text order by a.attname::text)
           from pg_attribute a
           where a.attrelid = x.indrelid and a.attnum = any(x.indkey)) = array['chain_id', 'lock_id']
  loop
    execute format('drop index public.%I', r.relname);
  end loop;
end $$;

alter table public.token_locks
  add constraint token_locks_chain_locker_lock_key unique (chain_id, locker, lock_id);

commit;

-- Rollback (only if nothing has written a V2 lock yet):
--   alter table public.token_locks drop constraint token_locks_chain_locker_lock_key;
--   alter table public.token_locks add constraint token_locks_chain_id_lock_id_key unique (chain_id, lock_id);
--   alter table public.token_locks drop column rewards_claimed, drop column locker;
