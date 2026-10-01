// Run: npx tsx lib/probets/proof.test.mts
import { encodeEventTopics, encodeAbiParameters, parseAbi } from "viem";
import { toGwei, transfersOf, tokenSoldFrom, ethInflowWei } from "./proof.js";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else { console.log(`  FAIL ${name} ${extra}`); failures++; }
}

const abi = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Withdrawal(address indexed src, uint256 wad)",
]);
const CUSTODY = "0x00000000000000000000000000000000000000c5";
const ROUTER = "0x00000000000000000000000000000000000000d1";
const WETH = "0x4200000000000000000000000000000000000006";
const TOKEN = "0x00000000000000000000000000000000000000aa";
const transfer = (address: string, from: string, to: string, value: bigint) => ({
  address,
  topics: encodeEventTopics({ abi, eventName: "Transfer", args: { from: from as any, to: to as any } }),
  data: encodeAbiParameters([{ type: "uint256" }], [value]),
});
const withdrawal = (address: string, src: string, wad: bigint) => ({
  address,
  topics: encodeEventTopics({ abi, eventName: "Withdrawal", args: { src: src as any } }),
  data: encodeAbiParameters([{ type: "uint256" }], [wad]),
});

console.log("\ntoGwei");
check("0.1 is exactly 100000000 gwei", toGwei(0.1) === 100_000_000n);
check("a float-sum artefact still lands on the right gwei", toGwei(0.1 + 0.2) === 300_000_000n);

console.log("\nTransfers");
const sold = [transfer(TOKEN, CUSTODY, ROUTER, 1000n), transfer(WETH, ROUTER, CUSTODY, 5n * 10n ** 17n)];
check("a Transfer from custody on the deposit's token is found", tokenSoldFrom(sold, TOKEN, CUSTODY));
check("the same Transfer on a different token does not count", !tokenSoldFrom(sold, "0x00000000000000000000000000000000000000bb", CUSTODY));
check("someone else's Transfer does not count as custody selling", !tokenSoldFrom([transfer(TOKEN, ROUTER, CUSTODY, 1000n)], TOKEN, CUSTODY));
check("a zero-value Transfer does not count", !tokenSoldFrom([transfer(TOKEN, CUSTODY, ROUTER, 0n)], TOKEN, CUSTODY));
check("a log that is not a Transfer is skipped, not fatal", transfersOf([withdrawal(TOKEN, CUSTODY, 1n)], TOKEN).length === 0);

console.log("\nETH inflow");
check("WETH sent to custody counts", ethInflowWei(sold, WETH, CUSTODY) === 5n * 10n ** 17n);
const unwrapped = [transfer(TOKEN, CUSTODY, ROUTER, 1000n), transfer(WETH, ROUTER, ROUTER, 3n * 10n ** 17n), withdrawal(WETH, ROUTER, 3n * 10n ** 17n)];
check("a router unwrap paying native ETH counts", ethInflowWei(unwrapped, WETH, CUSTODY) === 3n * 10n ** 17n);
const both = [...sold, withdrawal(WETH, ROUTER, 2n * 10n ** 17n)];
check("WETH transferred plus ETH unwrapped add up", ethInflowWei(both, WETH, CUSTODY) === 7n * 10n ** 17n);
check("custody unwrapping its own WETH is not counted twice", ethInflowWei([...sold, withdrawal(WETH, CUSTODY, 5n * 10n ** 17n)], WETH, CUSTODY) === 5n * 10n ** 17n);
check("WETH moving between others is not inflow", ethInflowWei([transfer(WETH, ROUTER, "0x00000000000000000000000000000000000000e9", 9n)], WETH, CUSTODY) === 0n);
check("an unrelated token to custody is not inflow", ethInflowWei([transfer(TOKEN, ROUTER, CUSTODY, 9n)], WETH, CUSTODY) === 0n);

if (failures) { console.log(`\n${failures} proof check(s) failed.`); process.exit(1); }
console.log("\nAll proof checks passed.");
