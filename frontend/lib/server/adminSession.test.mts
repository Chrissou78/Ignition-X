// Run: npx tsx lib/server/adminSession.test.mts
import { SESSION_TTL_MS, checkSessionToken, resolveSessionSecret, signSessionToken } from "./adminSessionCore.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const SECRET = "test-secret";
const NOW = 1_800_000_000_000;
const WALLET = "0xAbCdEf0000000000000000000000000000000001";
const admins = new Set([WALLET.toLowerCase()]);
const isAdmin = (w: string) => admins.has(w.toLowerCase());
const opts = { secret: SECRET, now: NOW, isAdmin };

const { token, exp } = signSessionToken(WALLET, SECRET, NOW);
check("expiry is now + 12 h", exp === NOW + SESSION_TTL_MS && SESSION_TTL_MS === 12 * 3600_000);
check("round trip", checkSessionToken(token, opts)?.wallet === WALLET.toLowerCase());
check("valid just before expiry", checkSessionToken(token, { ...opts, now: exp - 1 }) !== null);

const [payload, sig] = token.split(".");
const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const forged = b64u({ wallet: WALLET.toLowerCase(), exp: exp + 10 * SESSION_TTL_MS });
check("tampered payload (new exp, old signature)", checkSessionToken(`${forged}.${sig}`, opts) === null);
const otherWallet = b64u({ wallet: "0x0000000000000000000000000000000000000002", exp });
check("tampered payload (other wallet)", checkSessionToken(`${otherWallet}.${sig}`, opts) === null);
const flipped = sig.slice(0, -2) + (sig.endsWith("AA") ? "BB" : "AA");
check("tampered signature", checkSessionToken(`${payload}.${flipped}`, opts) === null);
check("truncated signature", checkSessionToken(`${payload}.${sig.slice(0, 10)}`, opts) === null);

check("expired", checkSessionToken(token, { ...opts, now: exp }) === null);
check("wrong secret", checkSessionToken(token, { ...opts, secret: "other-secret" }) === null);
check("wallet removed from the admin list", checkSessionToken(token, { ...opts, isAdmin: () => false }) === null);

for (const [name, t] of [
  ["empty string", ""],
  ["no dot", "abc"],
  ["three parts", `${payload}.${sig}.x`],
  ["empty payload", `.${sig}`],
  ["empty signature", `${payload}.`],
  ["garbage", "!!!.???"],
  ["very long", "a".repeat(5000)],
  ["undefined", undefined],
  ["null", null],
  ["number", 42],
  ["object", {}],
] as const) {
  check(`malformed: ${name}`, checkSessionToken(t, opts) === null);
}
// Signed with the real secret, but the payload is not the right shape.
const { createHmac } = await import("node:crypto");
const signRaw = (p: string) => `${p}.${createHmac("sha256", SECRET).update(p).digest().toString("base64url")}`;
check("signed but not JSON", checkSessionToken(signRaw(Buffer.from("nope").toString("base64url")), opts) === null);
check("signed but no wallet", checkSessionToken(signRaw(b64u({ exp })), opts) === null);
check("signed but exp is a string", checkSessionToken(signRaw(b64u({ v: 1, aud: "admin-usage", wallet: WALLET, exp: String(exp) })), opts) === null);
check("signed JSON null", checkSessionToken(signRaw(b64u(null)), opts) === null);
check("signed with the same shape is accepted (control)", checkSessionToken(signRaw(b64u({ v: 1, aud: "admin-usage", wallet: WALLET, exp })), opts) !== null);
check("signed token for another audience is refused", checkSessionToken(signRaw(b64u({ v: 1, aud: "something-else", wallet: WALLET, exp })), opts) === null);
check("signed token with no audience or version is refused", checkSessionToken(signRaw(b64u({ wallet: WALLET, exp })), opts) === null);
check("signed token with another version is refused", checkSessionToken(signRaw(b64u({ v: 2, aud: "admin-usage", wallet: WALLET, exp })), opts) === null);

// Secret resolution.
const long = "x".repeat(32);
check("explicit secret (32+ chars) wins", resolveSessionSecret({ ADMIN_SESSION_SECRET: ` ${long} `, SUPABASE_SERVICE_ROLE_KEY: "k" }) === long);
check("a short explicit secret falls back to the derived one", resolveSessionSecret({ ADMIN_SESSION_SECRET: "x".repeat(31), SUPABASE_SERVICE_ROLE_KEY: "k" }) === resolveSessionSecret({ SUPABASE_SERVICE_ROLE_KEY: "k" }));
check("a short explicit secret with nothing to derive from is null", resolveSessionSecret({ ADMIN_SESSION_SECRET: "short" }) === null);
const derived = resolveSessionSecret({ SUPABASE_SERVICE_ROLE_KEY: "k" });
check("derived from the service role key, labelled", !!derived && derived !== "k" && derived === resolveSessionSecret({ SUPABASE_SERVICE_ROLE_KEY: "k" }));
check("different key gives a different derived secret", derived !== resolveSessionSecret({ SUPABASE_SERVICE_ROLE_KEY: "k2" }));
check("neither set is null", resolveSessionSecret({}) === null && resolveSessionSecret({ ADMIN_SESSION_SECRET: "  " }) === null);

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall passed");
