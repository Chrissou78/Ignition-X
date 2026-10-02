import {
  BaseError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  InternalRpcError,
  RawContractError,
} from "viem";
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

// Representative viem errors, built from the real classes.
const abi = [] as const;
const zeroData = new ContractFunctionExecutionError(
  new ContractFunctionZeroDataError({ functionName: "creatorFeeVaultOf" }),
  { abi, functionName: "creatorFeeVaultOf" }
);
// What a node returns for a call to a function the contract doesn't have:
// "execution reverted", RPC code 3, no revert data.
const bareRevert = new ContractFunctionExecutionError(
  new ContractFunctionRevertedError({ abi, functionName: "creatorFeeVaultOf", message: "execution reverted", cause: new RawContractError({ message: "execution reverted" }) }),
  { abi, functionName: "creatorFeeVaultOf" }
);
// viem maps any -32603 internal error with a message to a revert error; some
// RPCs send one for a timeout.
const internalTimeout = new ContractFunctionExecutionError(
  new ContractFunctionRevertedError({ abi, functionName: "creatorFeeVaultOf", message: "request timed out", cause: new InternalRpcError(new Error("request timed out")) }),
  { abi, functionName: "creatorFeeVaultOf" }
);
const revertWithData = new ContractFunctionExecutionError(
  new ContractFunctionRevertedError({ abi, functionName: "creatorFeeVaultOf", data: "0x08c379a0", message: "execution reverted", cause: new RawContractError({ data: "0x08c379a0", message: "execution reverted" }) }),
  { abi, functionName: "creatorFeeVaultOf" }
);

check("isMissingFunctionError: empty return data is missing", isMissingFunctionError(zeroData));
check("isMissingFunctionError: bare 'execution reverted' (code 3, no data) is missing", isMissingFunctionError(bareRevert));
check("isMissingFunctionError: -32603 internal error wrapped as a revert is NOT missing", !isMissingFunctionError(internalTimeout));
check("isMissingFunctionError: a revert that carries data is NOT missing", !isMissingFunctionError(revertWithData));
check("isMissingFunctionError: a plain network error is NOT missing", !isMissingFunctionError(new Error("fetch failed")));
check("isMissingFunctionError: a viem error with no revert cause is NOT missing", !isMissingFunctionError(new BaseError("HTTP request failed")));
check("isMissingFunctionError: non-errors are NOT missing", !isMissingFunctionError(null) && !isMissingFunctionError("x"));

console.log(failures === 0 ? "\nAll fee-mode checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
