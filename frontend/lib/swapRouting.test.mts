import { isLocallyRouted } from "./swapRouting.js";

let failures = 0;
function check(name: string, cond: boolean) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}`);
  if (!cond) failures++;
}

check("a chain with the V3 platform router routes locally", isLocallyRouted({ platformFeeRouterV2Address: "0x2a250840f6204a581a34541249e635345aEA330B" }));
check("a V4-only chain (zero router) does not", !isLocallyRouted({ platformFeeRouterV2Address: "0x0000000000000000000000000000000000000000" }));
check("no router field does not", !isLocallyRouted({}));
check("no chain does not", !isLocallyRouted(undefined));

console.log(failures === 0 ? "\nAll swap routing checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
