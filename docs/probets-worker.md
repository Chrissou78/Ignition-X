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

## Alerts

Each is sent once per occurrence:
- a match still unsettled 8 hours after kickoff — settle it from the console;
- the ESPN feed failing for more than 2 hours;
- any problem a pass reports, at most once a day per distinct message.
