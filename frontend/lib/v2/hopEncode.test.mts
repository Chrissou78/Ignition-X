import { decodeAbiParameters, type Address } from "viem";
import { planV4Hop, CONTRACT_BALANCE, MSG_SENDER, ADDRESS_THIS } from "./hopEncode.js";

// The command sequences were simulated against Robinhood mainnet (eth_simulateV1, every branch below) before this
// test pinned them; the router there decodes V3_SWAP_EXACT_IN with a sixth field, uint256[] minHopPriceX36.
let failures = 0;
function check(name: string, cond: boolean, detail?: string) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${!cond && detail ? ` — ${detail}` : ""}`);
  if (!cond) failures++;
}

const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73" as Address;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const HOOD = "0x2932B2f5761cadCa5cB3e09D940092cA723D9EE2" as Address;
const HOOK = "0x2201b9402093d631A4bD5178204571616b0DaACC" as Address;
const ethKey = { currency0: ZERO, currency1: HOOD, fee: 0, tickSpacing: 200, hooks: HOOK };
const usdgKey = { currency0: USDG, currency1: HOOD, fee: 0, tickSpacing: 200, hooks: HOOK };
const PATH = "0x5fc5360d0400a0fd4f2af552add042d716f1d1680001f40bd7d308f8e1639fab988df18a8011f41eacad73" as const;
const base = { token: HOOD, weth: WETH, amountIn: 1000n, minOut: 900n };

const v3Args = [{ type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "bytes" }, { type: "bool" }, { type: "uint256[]" }] as const;

// USDG -> Hood (ETH pair): V3 (pulled from the user), unwrap, V4.
const a = planV4Hop({ ...base, side: "buy", key: ethKey, pairCurrency: ZERO, other: { address: USDG, isNative: false }, v3Path: PATH });
check("USDG -> ETH-pair launch: V3, UNWRAP, V4", a.commands === "0x000c10", a.commands);
const [rcpt, amt, min, path, payerIsUser, hops] = decodeAbiParameters(v3Args, a.inputs[0]);
check("its V3 leg pays from the user to the router, no floor, six fields", rcpt === ADDRESS_THIS && amt === 1000n && min === 0n && path === PATH && payerIsUser && hops.length === 0);
check("no ETH sent, USDG pulled", a.value === 0n && a.pullToken === USDG);

// ETH -> launch on a USDG pair: wrap, V3 from the router, V4 (no unwrap).
const b = planV4Hop({ ...base, side: "buy", key: usdgKey, pairCurrency: USDG, other: { address: ZERO, isNative: true }, v3Path: PATH });
check("ETH -> USDG-pair launch: WRAP, V3, V4", b.commands === "0x0b0010", b.commands);
check("ETH is sent and nothing pulled", b.value === 1000n && b.pullToken === null);
check("its V3 leg is paid by the router", decodeAbiParameters(v3Args, b.inputs[1])[4] === false);

// WETH -> ETH-pair launch: pull, unwrap, V4.
const c = planV4Hop({ ...base, side: "buy", key: ethKey, pairCurrency: ZERO, other: { address: WETH, isNative: false }, v3Path: null });
check("WETH -> ETH-pair launch: PERMIT2_TRANSFER_FROM, UNWRAP, V4", c.commands === "0x020c10", c.commands);

// Hood -> USDG (ETH pair): V4 to the router, wrap, V3 of the whole balance to the caller with the floor.
const d = planV4Hop({ ...base, side: "sell", key: ethKey, pairCurrency: ZERO, other: { address: USDG, isNative: false }, v3Path: PATH });
check("ETH-pair launch -> USDG: V4, WRAP, V3", d.commands === "0x100b00", d.commands);
const dv3 = decodeAbiParameters(v3Args, d.inputs[2]);
check("the V3 leg sends the whole balance to the caller with the trade's minimum", dv3[0] === MSG_SENDER && dv3[1] === CONTRACT_BALANCE && dv3[2] === 900n);
check("the launch token is pulled", d.pullToken === HOOD && d.value === 0n);

// Hood -> WETH (ETH pair): V4, wrap, sweep with the floor.
const e = planV4Hop({ ...base, side: "sell", key: ethKey, pairCurrency: ZERO, other: { address: WETH, isNative: false }, v3Path: null });
check("ETH-pair launch -> WETH: V4, WRAP, SWEEP", e.commands === "0x100b04", e.commands);

// USDG-pair launch -> ETH: V4, V3 to the router, unwrap to the caller with the floor.
const f = planV4Hop({ ...base, side: "sell", key: usdgKey, pairCurrency: USDG, other: { address: ZERO, isNative: true }, v3Path: PATH });
check("USDG-pair launch -> ETH: V4, V3, UNWRAP", f.commands === "0x10000c", f.commands);
const [uRcpt, uMin] = decodeAbiParameters([{ type: "address" }, { type: "uint256" }], f.inputs[2]);
check("the unwrap carries the minimum and pays the caller", uRcpt === MSG_SENDER && uMin === 900n);

console.log(failures === 0 ? "\nAll V4 hop encoding checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
