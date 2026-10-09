import { feeModePill, ctoTag, launchFeeMode } from "./feeModePill.js";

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

const b = feeModePill("burn");
check("burn label", b?.label === "Burn" && b.tone === "silver");
check("burn tooltip", b?.title === "Trading fees buy this token back and burn it.", b?.title);

check("V1 row follows fee_mode", launchFeeMode({ version: 1, fee_mode: "creator", base_dest: null }) === "creator");
check("a row without a version follows fee_mode", launchFeeMode({ fee_mode: "stakers" }) === "stakers");
check("V1 row without fee_mode has no pill", launchFeeMode({ version: 1, fee_mode: null }) === null);
check("V2 Stakers", launchFeeMode({ version: 2, base_dest: 0, fee_mode: "stakers" }) === "stakers");
check("V2 Creator", launchFeeMode({ version: 2, base_dest: 1, fee_mode: "creator" }) === "creator");
check("V2 Burn has a pill though fee_mode is null", launchFeeMode({ version: 2, base_dest: 2, fee_mode: null }) === "burn");
check("V2 reads base_dest, not a stale fee_mode", launchFeeMode({ version: 2, base_dest: 0, fee_mode: "creator" }) === "stakers");
check("V2 without a destination has no pill", launchFeeMode({ version: 2, base_dest: null, fee_mode: null }) === null);

const t = ctoTag("2026-10-02T12:00:00Z", "dev sold everything on day two");
check("CTO tag label", t?.label === "CTO");
check("CTO tooltip names the date and reason", Boolean(t?.title.startsWith("Community takeover on ")) && Boolean(t?.title.endsWith(": dev sold everything on day two. Fees now go to stakers.")), t?.title);
check("no takeover, no tag", ctoTag(null, null) === null);
check("undefined takeover, no tag", ctoTag(undefined, undefined) === null);

console.log(failures === 0 ? "\nAll fee-pill checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
