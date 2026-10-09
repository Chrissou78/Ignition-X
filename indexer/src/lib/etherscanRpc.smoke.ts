// Live check of the Etherscan fallback (needs ETHERSCAN_API_KEY): every node request is refused, so viem's
// calls are all answered through Etherscan. Run: npx tsx src/lib/etherscanRpc.smoke.ts
import { config } from "dotenv"; config(); config({ path: "../.env" });
import assert from "node:assert/strict";
import { createPublicClient, http, parseAbi, parseAbiItem } from "viem";
import { createLimitedFetch } from "./rpcTransport.js";
import { createEtherscanRpc } from "./etherscanRpc.js";

const etherscan = createEtherscanRpc({ apiKey: process.env.ETHERSCAN_API_KEY!, chainId: 4663 });
const refusing = (async () => new Response("{}", { status: 403 })) as unknown as typeof fetch;
const fetchFn = createLimitedFetch({ minIntervalMs: 0, cooldownMs: 60_000, fetch: refusing, fallback: etherscan.answer, fallbackName: "Etherscan", log: () => {} });
const client = createPublicClient({ transport: http("https://refused.invalid", { fetchFn, retryCount: 0, timeout: 120_000 }) });

const head = await client.getBlockNumber();
assert.ok(head > 84_000_000n, `head ${head}`);
const launchBlock = 84255284n;
const logs = await client.getLogs({
  address: ["0xd3D4ba9673Dea4c871361a305455EE128486Da7e", "0x2201b9402093d631A4bD5178204571616b0DaACC"],
  fromBlock: launchBlock - 10n, toBlock: launchBlock + 10n,
});
assert.ok(logs.some((l) => l.transactionHash === "0xa0dc9c4b06119facb72e4fe5206e1b6b8b04570682046219e9bcc2019a12c70d"), "the $test launch tx is in the logs");
const transfers = await client.getLogs({
  address: "0x58756a412fDa97A5E099A636a4a27C658a28a88D",
  event: parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)"),
  fromBlock: launchBlock, toBlock: launchBlock,
});
assert.ok(transfers.length > 0 && transfers.every((t) => t.eventName === "Transfer" && typeof t.args.value === "bigint"), "decoded Transfer logs");
const block = await client.getBlock({ blockNumber: launchBlock });
assert.equal(block.number, launchBlock);
const tx = await client.getTransaction({ hash: logs[0].transactionHash! });
assert.equal(tx.blockNumber, logs[0].blockNumber);
const supply = await client.readContract({ address: "0x58756a412fDa97A5E099A636a4a27C658a28a88D", abi: parseAbi(["function totalSupply() view returns (uint256)"]), functionName: "totalSupply" });
assert.ok(supply > 0n);
console.log(`etherscan fallback smoke: ok (head ${head}, ${logs.length} factory/hook logs, ${transfers.length} transfers, block ts ${block.timestamp})`);
