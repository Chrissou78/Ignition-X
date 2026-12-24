import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const sql = readFileSync(new URL("../../migrations/2026-10-10-token-locker-v2.sql", import.meta.url), "utf8");
const body = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

assert.match(body, /set lock_timeout = '5s'/);
assert.match(body, /add column if not exists locker text/);
assert.match(body, /add column if not exists rewards_claimed jsonb not null default '\{\}'::jsonb/);
assert.match(body, /unique \(chain_id, locker, lock_id\)/);
assert.match(body, /0x6c4365dBBAdc7dd4148603Df027d1C1EdC0fE2EF/);
assert.doesNotMatch(body, /drop table|truncate|delete from/i, "additive only");
assert.match(body, /not x\.indisprimary/, "never drops the primary key");
console.log("lockerMigration.sql: ok");
