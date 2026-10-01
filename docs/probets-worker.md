# PROBETS worker — operations

The worker (`indexer/src/probets/worker.ts`) runs PROBETS without anyone
watching it: it pulls fixtures, opens markets for every NFL game and every
ranked college game, keeps each market's close at kickoff minus 30 minutes,
closes, voids and settles. It replaced the old web cron
(`scripts/probets-sync.sh`).

## Requirements

- The whole repository checked out on the server: the worker imports the
  PROBETS rules from `frontend/lib/probets/`.
- `indexer/.env` with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (already
  there for the indexer).
- Optional, for alerts: `TELEGRAM_BOT_TOKEN` (already there for the bot) and
  `PROBETS_ALERT_CHAT_ID`, the chat that receives them. Without the chat id,
  alerts are only logged.
- The migration `indexer/migrations/2026-10-01-probets-engine.sql` applied.

## First deploy — in this order

1. In the Supabase SQL editor, check no game already has two match-winner
   markets (the migration adds a unique index that would fail):

   ```sql
   select event_row_id, count(*) from public.probets_markets
    where kind = 'moneyline' and event_row_id is not null
    group by event_row_id having count(*) > 1;
   ```

   Expected: no rows. Then run the whole of
   `indexer/migrations/2026-10-01-probets-engine.sql`.
2. Build and restart the frontend — the bet page reads columns the migration
   adds, so it must not be built before it:
   `cd ~/hoodxchange && git pull && cd frontend && npm run build && pm2 restart hoodxchange`
3. Start the worker (below).
4. Remove the old cron (below).

## Start

```bash
cd ~/hoodxchange/indexer && pm2 start npm --name hoodxchange-probets -- run probets && pm2 save
```

## Check

```bash
pm2 logs hoodxchange-probets --lines 50
```

The ops console (`/4663/bet/admin` → Worker) shows the last run. It warns if
the worker has been silent for five minutes.

One manual tick, printing what it did:

```bash
cd ~/hoodxchange/indexer && npx tsx src/probets/worker.ts --once
```

A manual tick is safe alongside the running worker — every settlement and
refund is a single database transaction that refuses to apply twice — but it
runs the watchdog too, so it can send real alerts.

## Deploy a change

```bash
cd ~/hoodxchange && git pull && pm2 restart hoodxchange-probets
```

## Remove the old cron

```bash
crontab -l | grep -v probets-sync | crontab -
```

`PROBETS_CRON_SECRET` is no longer used; delete it from
`frontend/.env.local`.

## ETH accounting (Plan 2a)

Every PROBETS amount is ETH. To switch an environment over:

1. Set the boost tokens in `frontend/.env.local` (STAG and BRACKETS on
   mainnet), then rebuild the frontend — the value is read at build time:

   ```
   NEXT_PUBLIC_PROBETS_BOOST_TOKENS=0xcC142366735c882F7885d3c747db99e45E13E453,0x5E453647539D4DD766D7C4c3D6CE589900D39415
   ```

2. Before applying the migration, run the SQL suite locally to exercise every
   PROBETS money function:

   ```bash
   cd indexer && npm run test:probets
   ```

3. Run `indexer/migrations/2026-10-02-probets-eth.sql` in the Supabase SQL
   editor. It refuses to run if any USD money exists. The migration also fixes
   `apply_probets_ledger`, which previously failed every debit (bet, withdrawal
   request, fee sweep) on the balance check because Postgres checks the
   proposed insert row of an upsert.

4. Immediately rebuild and restart the frontend, and restart the worker — the
   old build reads the USD columns the migration renames:

   ```bash
   cd ~/hoodxchange && git pull && cd frontend && npm run build && pm2 restart hoodxchange && pm2 restart hoodxchange-probets
   ```

   Note: The PM2 process names are `hoodxchange` (frontend) and
   `hoodxchange-probets` (worker). Never `hoodxchange-frontend`.

5. PROBETS money routes accept mainnet only; testnet deposits, bets and
   withdrawals are refused.

**The holder boost:** STAG and BRACKETS holdings add together and boost the
part of a stake they cover. Cover already backing a wallet's open bets doesn't
count twice (computed in `place_probets_bet`).

**Token deposits and conversion:** Token deposits (anything but ETH or WETH)
wait as "pending conversion" in the ops console (Custody → Deposits waiting
to become ETH). Sell each from the PROBETS wallet, then record the ETH the
sale returned; the depositor is credited exactly that. A conversion transaction
can be recorded against one deposit only.

**Custody (ops console):** "Owed" now includes ETH staked in open markets and
queued withdrawals. Recording a conversion or a fee sweep asks the operator's
wallet to sign that specific action, and the server checks the transaction
on-chain: it succeeded, was sent from the PROBETS wallet, and (for a sweep)
paid the fee wallet 0x72388d2b7ABaC743107a3251C6652B9d49C215C4.

## Alerts

Each is sent once per occurrence:
- a match still unsettled 8 hours after kickoff — settle it from the console;
- the ESPN feed failing for more than 2 hours;
- any problem a pass reports, at most once a day per distinct message.
