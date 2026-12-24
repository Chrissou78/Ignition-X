import { encodeFunctionData, parseAbi, type Hex } from "viem";
import { decodeLaunchExtras, encodeLaunchExtras } from "./launchExtrasSuffix.js";

let failures = 0;
function check(name: string, cond: boolean) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}`);
  if (!cond) failures++;
}

const call = encodeFunctionData({ abi: parseAbi(["function createToken((string name, string symbol) p)"]), functionName: "createToken", args: [{ name: "Test", symbol: "TST" }] });
const extras = { bannerUrl: "https://example.mypinata.cloud/ipfs/QmBanner", extraSocials: [{ platform: "github", url: "https://github.com/x" }] };
const suffix = encodeLaunchExtras(extras)!;
const input = (call + suffix.slice(2)) as Hex;

check("round trip through the end of the call data", JSON.stringify(decodeLaunchExtras(input)) === JSON.stringify(extras));
check("the call data itself is untouched (it is a prefix)", input.startsWith(call));
check("no extras, no suffix", encodeLaunchExtras({}) === undefined && encodeLaunchExtras({ extraSocials: [] }) === undefined);
check("a banner alone", decodeLaunchExtras((call + encodeLaunchExtras({ bannerUrl: "https://b.example/x" })!.slice(2)) as Hex)?.bannerUrl === "https://b.example/x");
check("plain call data carries none", decodeLaunchExtras(call) === null);
check("a wrong magic is ignored", decodeLaunchExtras((input.slice(0, -2) + "00") as Hex) === null);
check("a length pointing before the selector is refused", decodeLaunchExtras(("0x" + "7b7d" + "ffff" + "49475831") as Hex) === null);
check("junk JSON is refused", decodeLaunchExtras((call + "7b7b" + "0002" + "49475831") as Hex) === null);
let threw = false;
try { encodeLaunchExtras({ bannerUrl: "https://x/" + "a".repeat(3000) }); } catch { threw = true; }
check("too long is refused at encode", threw);
check("malformed social entries are dropped", (decodeLaunchExtras((call + encodeLaunchExtras({ extraSocials: [{ platform: "x", url: "https://x" }, { platform: 3 } as any] })!.slice(2)) as Hex)?.extraSocials?.length ?? 0) === 1);

console.log(failures === 0 ? "\nAll launch extras checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
