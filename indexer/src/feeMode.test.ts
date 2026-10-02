import { BaseError, ContractFunctionZeroDataError } from "viem";
import { feeModeFor, firstNonZero, isMissingFunctionError } from "./feeMode.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}
const ZERO = "0x0000000000000000000000000000000000000000";
const POOL = "0x1111111111111111111111111111111111111111";
const VAULT = "0x2222222222222222222222222222222222222222";

check("target = staking pool → stakers", feeModeFor(POOL, POOL, VAULT) === "stakers");
check("target = vault → creator", feeModeFor(VAULT, POOL, VAULT) === "creator");
check("case-insensitive", feeModeFor(POOL.toUpperCase().replace("0X", "0x"), POOL, ZERO) === "stakers");
check("pool only (pre-creator-mode factory) → stakers", feeModeFor(POOL, POOL, ZERO) === "stakers");
check("unknown target → null, never a guess", feeModeFor("0x3333333333333333333333333333333333333333", POOL, VAULT) === null);
check("zero target → null", feeModeFor(ZERO, POOL, VAULT) === null);
check("zero pool and vault never match a zero target", feeModeFor(ZERO, ZERO, ZERO) === null);

check("firstNonZero: newest factory wins", firstNonZero([POOL, VAULT]) === POOL);
check("firstNonZero: skips zero entries", firstNonZero([ZERO, VAULT]) === VAULT);
check("firstNonZero: zero case-insensitive", firstNonZero(["0x0000000000000000000000000000000000000000", POOL]) === POOL);
check("firstNonZero: nothing set → zero", firstNonZero([ZERO, ZERO]) === ZERO && firstNonZero([]) === ZERO);

const noData = new BaseError("outer", { cause: new ContractFunctionZeroDataError({ functionName: "creatorFeeVaultOf" }) });
check("isMissingFunctionError: empty reply counts as missing", isMissingFunctionError(noData));
check("isMissingFunctionError: a plain network error does not", !isMissingFunctionError(new Error("fetch failed")));
check("isMissingFunctionError: a viem error with no revert cause does not", !isMissingFunctionError(new BaseError("HTTP request failed")));
check("isMissingFunctionError: non-errors do not", !isMissingFunctionError(null) && !isMissingFunctionError("x"));

console.log(failures === 0 ? "\nAll fee-mode checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
