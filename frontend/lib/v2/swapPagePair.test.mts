import { v4DirectSide, isLaunchPairCurrency } from "./swapPagePair.js";

let failures = 0;
function check(name: string, cond: boolean) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}`);
  if (!cond) failures++;
}

const ETH = { address: "0xEeeeeEeeeEeEeeeEeeeeEEEeeeeEeeeeeeeEEeE", isNative: true };
const HOOD = { address: "0x2932B2f5761cadCa5cB3e09D940092cA723D9EE2" };
const USDG = { address: "0x1111111111111111111111111111111111111111" };
const WETH = { address: "0x2222222222222222222222222222222222222222" };
const ethLaunch = { token_address: "0x2932b2f5761cadca5cb3e09d940092ca723d9ee2", pair_currency: "0x0000000000000000000000000000000000000000" };
const usdgLaunch = { token_address: HOOD.address, pair_currency: USDG.address.toUpperCase().replace("0X", "0x") };

check("ETH -> launch on an ETH pair is a buy", v4DirectSide(ethLaunch, ETH, HOOD) === "buy");
check("launch -> ETH on an ETH pair is a sell", v4DirectSide(ethLaunch, HOOD, ETH) === "sell");
check("WETH is not the ETH pair's currency (the pool holds native ETH)", v4DirectSide(ethLaunch, WETH, HOOD) === null);
check("USDG -> launch on an ETH pair needs a hop", v4DirectSide(ethLaunch, USDG, HOOD) === null);
check("USDG -> launch on a USDG pair is a buy, whatever the case of the address", v4DirectSide(usdgLaunch, USDG, HOOD) === "buy");
check("ETH -> launch on a USDG pair needs a hop", v4DirectSide(usdgLaunch, ETH, HOOD) === null);
check("no launch, no V4 side", v4DirectSide(null, ETH, HOOD) === null);
check("a row without a pair currency is not traded", v4DirectSide({ token_address: HOOD.address, pair_currency: null }, ETH, HOOD) === null);
check("ETH is the ETH pair's currency", isLaunchPairCurrency(ethLaunch, ETH));
check("USDG is not", !isLaunchPairCurrency(ethLaunch, USDG));

console.log(failures === 0 ? "\nAll swap page pair checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
