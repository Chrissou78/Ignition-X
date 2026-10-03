import { feeModePill, ctoTag } from "./feeModePill.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const s = feeModePill("stakers");
check("stakers label", s?.label === "Stakers" && s.tone === "ignite");
check("stakers tooltip", s?.title === "Trading fees pay holders who stake this token.", s?.title);
const c = feeModePill("creator");
check("creator label", c?.label === "Creator" && c.tone === "silver");
check("creator tooltip", c?.title === "Trading fees go to the creator's wallet.", c?.title);
check("no mode, no pill", feeModePill(null) === null);
check("undefined mode, no pill", feeModePill(undefined) === null);

const t = ctoTag("2026-10-02T12:00:00Z", "dev sold everything on day two");
check("CTO tag label", t?.label === "CTO");
check("CTO tooltip names the date and reason", Boolean(t?.title.startsWith("Community takeover on ")) && Boolean(t?.title.endsWith(": dev sold everything on day two. Fees now go to stakers.")), t?.title);
check("no takeover, no tag", ctoTag(null, null) === null);
check("undefined takeover, no tag", ctoTag(undefined, undefined) === null);

console.log(failures === 0 ? "\nAll fee-pill checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
