import { AddressLookupTableAccount, Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";

// Jupiter's public, keyless aggregator endpoint — fine for the SOL->USDC leg
// of a bridge deposit (low request volume, not latency-critical).
const JUPITER_BASE_URL = "https://lite-api.jup.ag/swap/v1";

// Jupiter's canonical mint for native SOL — using this as inputMint makes
// Jupiter auto-wrap/unwrap SOL via its own setup/cleanup instructions rather
// than requiring us to hold real SPL-wrapped SOL beforehand.
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

export interface JupiterQuote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  slippageBps: number;
  [key: string]: unknown;
}

export async function getJupiterQuote(params: {
  inputMint: string;
  outputMint: string;
  amount: string; // smallest unit of inputMint
  slippageBps: number;
}): Promise<JupiterQuote> {
  const search = new URLSearchParams({
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    amount: params.amount,
    slippageBps: String(params.slippageBps),
    swapMode: "ExactIn",
  });
  const res = await fetch(`${JUPITER_BASE_URL}/quote?${search}`);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Jupiter quote failed: ${res.status} ${body || res.statusText}`);
  }
  return res.json();
}

interface RawInstruction {
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: string; // base64
}

function toInstruction(raw: RawInstruction): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(raw.programId),
    keys: raw.accounts.map((a) => ({
      pubkey: new PublicKey(a.pubkey),
      isSigner: a.isSigner,
      isWritable: a.isWritable,
    })),
    data: Buffer.from(raw.data, "base64"),
  });
}

export interface JupiterSwapLeg {
  computeBudgetInstructions: TransactionInstruction[];
  instructions: TransactionInstruction[]; // setup + swap + cleanup, in execution order
  addressLookupTableAddresses: string[];
}

// Fetches the actual instructions for a previously-fetched quote. Must be
// called right before signing — Jupiter's route can go stale within
// seconds, same as the Across quote it's paired with.
export async function getJupiterSwapInstructions(params: {
  quoteResponse: JupiterQuote;
  userPublicKey: string;
}): Promise<JupiterSwapLeg> {
  const res = await fetch(`${JUPITER_BASE_URL}/swap-instructions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      quoteResponse: params.quoteResponse,
      userPublicKey: params.userPublicKey,
      wrapAndUnwrapSol: true,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Jupiter swap-instructions failed: ${res.status} ${body || res.statusText}`);
  }
  const data = await res.json();
  if (data.error) throw new Error(`Jupiter swap-instructions error: ${data.error}`);

  const instructions: TransactionInstruction[] = [];
  if (data.tokenLedgerInstruction) instructions.push(toInstruction(data.tokenLedgerInstruction));
  for (const ix of data.setupInstructions ?? []) instructions.push(toInstruction(ix));
  instructions.push(toInstruction(data.swapInstruction));
  if (data.cleanupInstruction) instructions.push(toInstruction(data.cleanupInstruction));

  return {
    computeBudgetInstructions: (data.computeBudgetInstructions ?? []).map(toInstruction),
    instructions,
    addressLookupTableAddresses: data.addressLookupTableAddresses ?? [],
  };
}

export async function resolveAddressLookupTables(
  connection: Connection,
  addresses: string[]
): Promise<AddressLookupTableAccount[]> {
  const tables = await Promise.all(
    addresses.map(async (addr) => (await connection.getAddressLookupTable(new PublicKey(addr))).value)
  );
  return tables.filter((t): t is AddressLookupTableAccount => t !== null);
}
