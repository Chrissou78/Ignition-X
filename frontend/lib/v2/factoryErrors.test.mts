import { readFileSync } from "node:fs";
import { ContractFunctionExecutionError, ContractFunctionRevertedError, UserRejectedRequestError, BaseError, encodeErrorResult, type Abi } from "viem";
import { v2Abis } from "../../config/v2.js";
import { describeFactoryError, factoryErrorMessage, decodeRevert } from "./factoryErrors.js";
import { MESSAGES } from "./createParams.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const abi = v2Abis.factory as unknown as Abi;
const A = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const NOW = 1_800_000_000;

// A real viem failure for a custom error: the encoded revert data decoded against the factory's generated ABI,
// wrapped the way simulateContract wraps it.
function revertWith(errorName: string, args: unknown[] = []) {
  const data = encodeErrorResult({ abi, errorName, args } as never);
  const cause = new ContractFunctionRevertedError({ abi, data, functionName: "createToken" });
  return new ContractFunctionExecutionError(cause, { abi, functionName: "createToken", args: [] });
}
const msg = (name: string, args: unknown[] = []) => factoryErrorMessage(revertWith(name, args), NOW);

// --- every error LaunchFactoryV2 declares is in the generated ABI, and the ones the brief names are mapped ----------
const src = readFileSync(new URL("../../../v2/contracts/LaunchFactoryV2.sol", import.meta.url), "utf8");
const declared = [...src.matchAll(/^\s*error (\w+)\(/gm)].map((m) => m[1]);
const inAbi = new Set((abi as readonly { type: string; name?: string }[]).filter((x) => x.type === "error").map((x) => x.name));
check("the contract's errors are in the generated ABI", declared.length > 15 && declared.every((n) => inAbi.has(n)), declared.filter((n) => !inAbi.has(n)).join(","));

const required = [
  "TickerTaken", "CooldownActive", "WrongValue", "PairNotEnabled", "OracleUnavailable", "OracleTooThin", "PriceOutOfRange",
  "InvalidWhitelistEntry", "DuplicateWhitelistEntry", "CreatorTaxTooHigh", "StealthTooLong", "WhitelistTooLong", "InsufficientOutput",
  "FirstBuyNotFilled", "MinOutWithoutFirstBuy", "InvalidTicker",
];
const sample: Record<string, unknown[]> = {
  CooldownActive: [BigInt(NOW + 125)], InvalidWhitelistEntry: [A], DuplicateWhitelistEntry: [A],
  InsufficientOutput: [5_000_000n * 10n ** 18n, 6_000_000n * 10n ** 18n],
};
for (const n of required) {
  const m = msg(n, sample[n] ?? []);
  check(`${n} is decoded from a real viem error and mapped to a sentence`, !!m && !m.includes("refused by the contract (") && m.length > 20, m);
}

// --- Specific wording --------------------------------------------------------------------------------------------------
check("TickerTaken uses the form's message", msg("TickerTaken") === MESSAGES.tickerTaken);
check("CooldownActive says how long is left", msg("CooldownActive", [BigInt(NOW + 125)]) === "Launch cooldown: you can launch again in 2m 5s.");
check("CooldownActive in the past is not a negative time", /just ended/.test(msg("CooldownActive", [BigInt(NOW - 5)]) ?? ""));
check("InvalidWhitelistEntry names the address", (msg("InvalidWhitelistEntry", [A]) ?? "").includes(A));
check("DuplicateWhitelistEntry names the address", (msg("DuplicateWhitelistEntry", [A]) ?? "").includes(A));
check("InsufficientOutput gives both amounts in tokens", /5,000,000 tokens.*6,000,000/.test(msg("InsufficientOutput", sample.InsufficientOutput) ?? ""), msg("InsufficientOutput", sample.InsufficientOutput));
check("OracleTooThin and OracleUnavailable differ", msg("OracleTooThin") !== msg("OracleUnavailable"));

// --- Fallbacks -----------------------------------------------------------------------------------------------------------
check("an error with no sentence is shown by name", describeFactoryError("SomethingNew") === "The launch was refused by the contract (SomethingNew).");
check("a user rejection in the wallet is recognised", factoryErrorMessage(new BaseError("denied", { cause: new UserRejectedRequestError(new Error("no")) }), NOW) === "You declined the request in your wallet.");
check("a network error is not a decodable revert", factoryErrorMessage(new Error("fetch failed"), NOW) === undefined && factoryErrorMessage(undefined, NOW) === undefined);
{
  // A plain revert("...") and an error missing from the ABI.
  const reason = new ContractFunctionRevertedError({ abi, data: "0x08c379a0" + "0000000000000000000000000000000000000000000000000000000000000020" + "0000000000000000000000000000000000000000000000000000000000000003" + "6e6f700000000000000000000000000000000000000000000000000000000000", functionName: "createToken" });
  check("a revert string is passed on", /nop/.test(factoryErrorMessage(new ContractFunctionExecutionError(reason, { abi, functionName: "createToken", args: [] }), NOW) ?? ""));
  const unknown = new ContractFunctionRevertedError({ abi, data: "0xdeadbeef", functionName: "createToken" });
  const d = decodeRevert(new ContractFunctionExecutionError(unknown, { abi, functionName: "createToken", args: [] }));
  check("an unknown selector is reported with the selector", d.errorName === undefined && /0xdeadbeef/.test(factoryErrorMessage(new ContractFunctionExecutionError(unknown, { abi, functionName: "createToken", args: [] }), NOW) ?? ""));
}

console.log(failures === 0 ? "\nAll factory error checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
