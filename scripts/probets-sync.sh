#!/usr/bin/env bash
#
# PROBETS sync tick. Put this on a cron every two minutes:
#
#   */2 * * * * /home/ubuntu/hoodxchange/scripts/probets-sync.sh >> /var/log/probets-sync.log 2>&1
#
# It runs constantly and costs almost nothing: the endpoint decides for itself
# whether there is anything worth doing (see frontend/lib/probets/schedule.ts).
# Most ticks are a couple of database reads. The scoreboard is only pulled from
# 45 minutes before a kickoff until six hours after, plus a few times a day to
# pick up newly announced fixtures.
#
# WHAT THIS IS FOR. It is not what stops a late bet — place_probets_bet refuses
# any bet once closes_at has passed, whatever the market's status flag says, so
# a missed tick cannot let someone bet on a game already under way. What a
# missed tick delays is SETTLEMENT: winners not paid, and a market still shown
# as open after the final whistle. That is a bad experience, not a hole.
#
# Requires PROBETS_CRON_SECRET to match the value in frontend/.env.local.

set -euo pipefail

URL="${PROBETS_SYNC_URL:-https://hoodxchange.com/api/probets/admin/sync}"
ENV_FILE="${PROBETS_ENV_FILE:-/home/ubuntu/hoodxchange/frontend/.env.local}"

# Read the secret from the same file the app reads it from, so rotating it in
# one place rotates it everywhere. Never echoed.
if [ -z "${PROBETS_CRON_SECRET:-}" ] && [ -r "$ENV_FILE" ]; then
  PROBETS_CRON_SECRET="$(grep -m1 '^PROBETS_CRON_SECRET=' "$ENV_FILE" | cut -d= -f2- || true)"
fi

if [ -z "${PROBETS_CRON_SECRET:-}" ]; then
  echo "$(date -Is) probets-sync: PROBETS_CRON_SECRET is not set — refusing to run" >&2
  exit 1
fi

response="$(curl -sS --max-time 90 -w '\n%{http_code}' \
  -X POST "$URL" \
  -H 'Content-Type: application/json' \
  -H "x-probets-cron-secret: ${PROBETS_CRON_SECRET}" \
  -d '{}')" || {
    echo "$(date -Is) probets-sync: request failed" >&2
    exit 1
  }

status="$(printf '%s' "$response" | tail -n1)"
body="$(printf '%s' "$response" | sed '$d')"

if [ "$status" != "200" ]; then
  echo "$(date -Is) probets-sync: HTTP $status $body" >&2
  exit 1
fi

# One line per tick, quiet enough to leave running and detailed enough to tell
# a working quiet day from a broken one.
echo "$(date -Is) $body"
