import { decodeFunctionData, toFunctionSelector } from "viem";
import { buildCtoInstruction } from "./adminCto.js";
import { v2Abis } from "../../config/v2.js";

let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const HOOK = "0x2201b9402093d631A4bD5178204571616b0DaACC" as const;
const POOL_ID = "0xd001d1cf68ca2c7fa9a6218d1568494c34807969824d5997ba42bac96158f7de";

const ins = buildCtoInstruction(HOOK, POOL_ID);
check("targets the hook", ins?.to === HOOK);
check("sends no value", ins?.value === "0");
check("calldata starts with the cto(bytes32) selector", ins?.data.startsWith(toFunctionSelector("cto(bytes32)")) === true, ins?.data);
check("calldata is the selector and exactly the pool id", ins?.data === `${toFunctionSelector("cto(bytes32)")}${POOL_ID.slice(2)}`, ins?.data);
const decoded = ins ? decodeFunctionData({ abi: v2Abis.hook, data: ins.data }) : null;
check("decodes back to cto(poolId)", decoded?.functionName === "cto" && decoded.args?.[0] === POOL_ID);
check("no pool id, no instruction", buildCtoInstruction(HOOK, null) === null && buildCtoInstruction(HOOK, undefined) === null && buildCtoInstruction(HOOK, "") === null);
check("a short pool id, no instruction", buildCtoInstruction(HOOK, "0x1234") === null);
check("a non-hex pool id, no instruction", buildCtoInstruction(HOOK, "pool") === null);

console.log(failures === 0 ? "\nAll admin CTO checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
