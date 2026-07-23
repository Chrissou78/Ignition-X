import { useCallback } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import {
  PublicKey,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  SystemProgram,
} from "@solana/web3.js";
import { BN } from "@coral-xyz/anchor";
import {
  getAssociatedTokenAddressSync,
  createApproveCheckedInstruction,
  getMint,
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
// NOTE: verify these are exported from the package root (dist/index.d.ts) before relying on this import.
// If not, these helpers need to be vendored from across-protocol/contracts' src/svm/web3-v1.
import {
  getSpokePoolProgram,
  getDepositPda,
  getDepositSeedHash,
  evmAddressToPublicKey,
  intToU8Array32,
} from "@across-protocol/contracts/dist/src/svm/web3-v1";
import { JupiterSwapLeg, resolveAddressLookupTables } from "@/lib/jupiter";

const SVM_SPOKE_POOL = "DLv3NggMiSaef97YCkew5xKUHDh13tVGZ7tydt3ZeAru";
const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

interface SolanaDepositParams {
  inputToken: string;   // Solana mint address of the token actually deposited into the vault (e.g. USDC)
  outputToken: string;  // EVM token address on destination chain (e.g. USDG on Robinhood Chain)
  inputAmount: string;  // smallest unit of inputToken, post-swap if swapLeg is set
  outputAmount: string; // smallest unit, from Across quote
  destinationChainId: number; // 4663 for Robinhood Chain
  recipientEvmAddress: string; // 0x... — where funds land on the destination chain
  integratorId?: string; // e.g. "0xdead", assigned by Across
  // Across's SVM SpokePool only accepts specific bridgeable SPL tokens (e.g.
  // USDC) as inputToken — it has no notion of swapping first. When the user
  // wants to bridge an asset that isn't directly bridgeable (native SOL),
  // the caller fetches a Jupiter swap-to-USDC leg and passes it here so the
  // swap + approve + deposit all land in one atomic Solana transaction.
  swapLeg?: JupiterSwapLeg;
}

export function useSolanaDeposit() {
  const { connection } = useConnection();
  const { publicKey, signTransaction } = useWallet();

  const deposit = useCallback(
    async (params: SolanaDepositParams): Promise<string> => {
      if (!publicKey || !signTransaction) {
        throw new Error("Connect a Solana wallet first (Phantom, SafePal, etc.)");
      }

      const inputTokenPk = new PublicKey(params.inputToken);
      const program = getSpokePoolProgram({ connection } as any);
      const programId = program.programId;

      const quoteTimestamp = Math.floor(Date.now() / 1000) - 1;
      const fillDeadline = quoteTimestamp + 3600;
      const exclusivityDeadline = 0;
      const exclusiveRelayer = PublicKey.default;
      const message = Buffer.from([]);

      // Robinhood Chain (EVM) recipient — Across expects this as a 32-byte padded pubkey
      // representing the EVM address for cross-VM destinations.
      const recipientBytes = Buffer.alloc(32);
      Buffer.from(params.recipientEvmAddress.replace(/^0x/, ""), "hex").copy(recipientBytes, 12);
      const recipient = new PublicKey(recipientBytes);

      const outputTokenPk = evmAddressToPublicKey(params.outputToken);
      const outputAmountBytes = intToU8Array32(new BN(params.outputAmount));

      const depositData = {
        depositor: publicKey,
        recipient,
        inputToken: inputTokenPk,
        outputToken: outputTokenPk,
        inputAmount: new BN(params.inputAmount),
        outputAmount: outputAmountBytes,
        destinationChainId: new BN(params.destinationChainId),
        exclusiveRelayer,
        quoteTimestamp: new BN(quoteTimestamp),
        fillDeadline: new BN(fillDeadline),
        exclusivityParameter: new BN(exclusivityDeadline),
        message,
      };

      const [statePda] = PublicKey.findProgramAddressSync(
        [Buffer.from("state"), new BN(0).toArrayLike(Buffer, "le", 8)],
        programId
      );
      const vault = getAssociatedTokenAddressSync(
        inputTokenPk, statePda, true, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID
      );
      const userTokenAccount = getAssociatedTokenAddressSync(inputTokenPk, publicKey);
      const tokenDecimals = (await getMint(connection, inputTokenPk, undefined, TOKEN_PROGRAM_ID)).decimals;
      const delegatePda = getDepositPda(depositData as any, programId);

      const approveIx = createApproveCheckedInstruction(
        userTokenAccount, inputTokenPk, delegatePda, publicKey,
        BigInt(params.inputAmount), tokenDecimals, undefined, TOKEN_PROGRAM_ID
      );

      const depositIx: TransactionInstruction = await program.methods
        .deposit(
          publicKey, recipient, inputTokenPk, outputTokenPk,
          new BN(params.inputAmount), outputAmountBytes,
          new BN(params.destinationChainId), exclusiveRelayer,
          quoteTimestamp, fillDeadline, exclusivityDeadline, message
        )
        .accountsPartial({
          state: statePda, delegate: delegatePda, signer: publicKey,
          depositorTokenAccount: userTokenAccount, vault, mint: inputTokenPk,
          tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId, program: programId,
        })
        .instruction();

      const instructions: TransactionInstruction[] = [];
      if (params.swapLeg) {
        instructions.push(...params.swapLeg.computeBudgetInstructions, ...params.swapLeg.instructions);
      }
      instructions.push(approveIx, depositIx);

      if (params.integratorId) {
        instructions.push(new TransactionInstruction({
          keys: [{ pubkey: publicKey, isSigner: true, isWritable: true }],
          data: Buffer.from(params.integratorId, "utf-8"),
          programId: MEMO_PROGRAM_ID,
        }));
      }

      const { blockhash } = await connection.getLatestBlockhash();

      // A Jupiter swap leg routes through many accounts and typically relies
      // on address lookup tables to fit — a legacy Transaction has no notion
      // of those, so it needs the v0 message format. Without a swap leg the
      // instruction set is small enough that plain legacy Transaction (as
      // before) is simpler and works fine.
      let signature: string;
      if (params.swapLeg) {
        const lookupTables = await resolveAddressLookupTables(
          connection,
          params.swapLeg.addressLookupTableAddresses
        );
        const messageV0 = new TransactionMessage({
          payerKey: publicKey,
          recentBlockhash: blockhash,
          instructions,
        }).compileToV0Message(lookupTables);
        const signed = await signTransaction(new VersionedTransaction(messageV0));
        signature = await connection.sendRawTransaction(signed.serialize());
      } else {
        const tx = new Transaction().add(...instructions);
        tx.feePayer = publicKey;
        tx.recentBlockhash = blockhash;
        const signed = await signTransaction(tx);
        signature = await connection.sendRawTransaction(signed.serialize());
      }

      await connection.confirmTransaction(signature, "confirmed");
      return signature;
    },
    [connection, publicKey, signTransaction]
  );

  return { deposit, connected: !!publicKey, publicKey };
}
