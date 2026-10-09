import { isHiddenByStealth, stealthListFilter } from "./stealth.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const until = "2026-10-09T12:10:00.000Z";
const t = Date.parse(until);

check("a V1 row is never hidden", !isHiddenByStealth({ version: 1, stealth_until: null }, t - 1000));
check("a V1 row is never hidden, even with a stray window", !isHiddenByStealth({ version: 1, stealth_until: until }, t - 1000));
check("a row without a version is a V1 row and is never hidden", !isHiddenByStealth({ stealth_until: until }, t - 1000));
check("a V2 row is hidden while the window is open", isHiddenByStealth({ version: 2, stealth_until: until }, t - 1));
check("a V2 row is hidden at the start of its window", isHiddenByStealth({ version: 2, stealth_until: until }, t - 600_000));
check("a V2 row is listed at the instant the window ends", !isHiddenByStealth({ version: 2, stealth_until: until }, t));
check("a V2 row is listed after the window", !isHiddenByStealth({ version: 2, stealth_until: until }, t + 1));
check("a V2 row with no window is listed", !isHiddenByStealth({ version: 2, stealth_until: null }, t));
check("a V2 row with an undefined window is listed", !isHiddenByStealth({ version: 2 }, t));
check("a window that does not parse never hides a launch", !isHiddenByStealth({ version: 2, stealth_until: "not a date" }, t));

check("the server filter keeps null windows and ended windows", stealthListFilter(t) === `stealth_until.is.null,stealth_until.lte.${until}`, stealthListFilter(t));

console.log(failures === 0 ? "\nAll stealth checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
