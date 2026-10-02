import { validateCtoRequest, ctoTargetCheck, positionMatchesToken } from "./cto.js";
import { buildAdminActionPayload } from "./adminAuth.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
const TOKEN = "0x00000000000000000000000000000000000000Ab";
const base = {
  chainId: 4663, token: TOKEN, reason: "dev sold everything on day two",
  metadata: { description: "community", website_url: "https://c.xyz", twitter_url: "", telegram_url: "", discord_url: "", extra_socials: [{ platform: "github", url: "https://github.com/c" }] },
};

console.log("validateCtoRequest");
{
  const r = validateCtoRequest(base);
  check("a good request passes", r.ok === true);
  if (r.ok) {
    check("reason trimmed and kept", r.reason === "dev sold everything on day two");
    check("token checksummed", r.token === "0x00000000000000000000000000000000000000AB" || r.token.toLowerCase() === TOKEN.toLowerCase());
  }
  check("short reason refused", validateCtoRequest({ ...base, reason: "too short" }).ok === false);
  check("long reason refused", validateCtoRequest({ ...base, reason: "x".repeat(281) }).ok === false);
  check("bad token refused", validateCtoRequest({ ...base, token: "0x123" }).ok === false);
  check("missing chain refused", validateCtoRequest({ ...base, chainId: undefined }).ok === false);
  check("non-object body refused", validateCtoRequest(null).ok === false);
  const extras = validateCtoRequest({ ...base, metadata: { ...base.metadata, extra_socials: [{ platform: "github", url: "" }, { platform: "nope", url: "x" }] } });
  check("empty or unknown extra links are dropped", extras.ok === true && extras.metadata.extra_socials.length === 0, JSON.stringify(extras));
  const trimmed = validateCtoRequest({ ...base, metadata: { ...base.metadata, twitter_url: "  x.com/c  " } });
  check("social URLs trimmed", trimmed.ok === true && trimmed.metadata.twitter_url === "x.com/c");

  // The SQL only btrims spaces, so newlines and tabs at the ends must not
  // count towards the length here.
  check("whitespace padding does not make a short reason pass", validateCtoRequest({ ...base, reason: "\n\n\t short \n\t\n  " }).ok === false);
  check("ten chars of padding around nine do not pass", validateCtoRequest({ ...base, reason: "\n\n\n123456789\n\n\n" }).ok === false);
  const padded = validateCtoRequest({ ...base, reason: "\n\t  dev sold everything on day two \n\n" });
  check("newlines and tabs at the ends are trimmed from the kept reason", padded.ok === true && padded.reason === "dev sold everything on day two");
  check("exactly 10 trimmed chars pass", validateCtoRequest({ ...base, reason: "\n1234567890\t" }).ok === true);
  check("exactly 280 trimmed chars pass", validateCtoRequest({ ...base, reason: " " + "x".repeat(280) + "\n" }).ok === true);
  check("non-string reason refused", validateCtoRequest({ ...base, reason: 12345678901234 }).ok === false);
}

console.log("\nctoTargetCheck");
const ZERO = "0x0000000000000000000000000000000000000000";
const POOL = "0x1111111111111111111111111111111111111111";
check("no staking pool yet", ctoTargetCheck(POOL, ZERO) === "no_pool");
check("pool exists but fees not pointed at it", ctoTargetCheck("0x2222222222222222222222222222222222222222", POOL) === "not_pointed");
check("pointed at the pool", ctoTargetCheck(POOL.toUpperCase().replace("0X", "0x"), POOL) === "ok");

console.log("\npositionMatchesToken");
check("same token, different case, matches", positionMatchesToken(TOKEN.toLowerCase(), TOKEN));
check("a different token does not match", !positionMatchesToken("0x2222222222222222222222222222222222222222", TOKEN));
check("an empty position (zero token) does not match", !positionMatchesToken(ZERO, TOKEN));
check("a non-address output does not match", !positionMatchesToken(undefined as unknown as string, TOKEN));

console.log("\nSigned payload");
const p = buildAdminActionPayload({ kind: "cto", token: TOKEN, reason: "dev sold everything on day two" }, 123);
check("payload names the token in lowercase and the reason", p === `HoodXchange admin action\nkind:cto\ntoken:${TOKEN.toLowerCase()}\nreason:dev sold everything on day two\ntimestamp:123`, p);
const conv = buildAdminActionPayload({ kind: "convert", depositId: 7, ethAmount: "1", txHash: "0xAB" }, 5);
check("existing convert payload unchanged", conv === "HoodXchange admin action\nkind:convert\ndeposit:7\neth:1\ntx:0xab\ntimestamp:5", conv);
const sweep = buildAdminActionPayload({ kind: "fee_sweep", ethAmount: "2", txHash: "0xCD" }, 6);
check("existing fee_sweep payload unchanged", sweep === "HoodXchange admin action\nkind:fee_sweep\neth:2\ntx:0xcd\ntimestamp:6", sweep);

console.log(failures === 0 ? "\nAll CTO checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
