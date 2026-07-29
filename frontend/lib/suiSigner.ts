// Bridges a Sui Wallet Standard wallet (Phantom, Sui Wallet, etc.) into the
// `Signer` shape LI.FI's SuiProvider expects.
//
// LI.FI's SuiProvider.getSigner() wants a `@mysten/sui` `Signer` — an
// abstract class built around raw key material (`sign(bytes)` signs an
// already-intent-wrapped hash directly), which is NOT something a browser
// extension wallet ever exposes — real wallets only ever agree to sign a
// full, human-readable Transaction they can display, never a bare hash
// (that would be blind-signing). The actual call path that matters, though,
// is narrower: tracing @mysten/sui's own SuiClient.core.signAndExecuteTransaction
// shows it only ever calls `signer.toSuiAddress()` and `signer.signTransaction
// (bytes)` — both concrete, overridable methods, never the abstract `sign()`.
// Overriding just those two lets this delegate to the wallet's own
// `sui:signTransaction` feature (which returns exactly the
// `{ bytes, signature }` shape `signTransaction()` is meant to return) without
// ever needing raw key material or implementing the abstract methods for real.
import { Signer } from "@mysten/sui/cryptography";
import type { SignatureWithBytes } from "@mysten/sui/cryptography";
import { Transaction } from "@mysten/sui/transactions";
import { signTransaction as walletStandardSignTransaction } from "@mysten/wallet-standard";
import type { WalletAccount } from "@wallet-standard/base";
import type { WalletWithSuiFeatures } from "@mysten/wallet-standard";

export class WalletStandardSuiSigner extends Signer {
  constructor(
    private wallet: WalletWithSuiFeatures,
    private account: WalletAccount,
    private chain: `sui:${string}`
  ) {
    super();
  }

  toSuiAddress(): string {
    return this.account.address;
  }

  async signTransaction(bytes: Uint8Array): Promise<SignatureWithBytes> {
    const transaction = Transaction.from(bytes);
    const result = await walletStandardSignTransaction(this.wallet, {
      transaction,
      account: this.account,
      chain: this.chain,
    });
    return { bytes: result.bytes, signature: result.signature };
  }

  // Never actually called by the execution path above — LI.FI/SuiClient only
  // ever reach toSuiAddress()/signTransaction() for a wallet-driven signer.
  // Annotated `Promise<never>` (not `Promise<Uint8Array>`, which defaults to
  // the wider `Uint8Array<ArrayBufferLike>` under TS's typed-array generics)
  // — `never` is assignable to the base class's stricter
  // `Promise<Uint8Array<ArrayBuffer>>` return type.
  async sign(_bytes: Uint8Array): Promise<never> {
    throw new Error("Raw byte signing isn't supported for a wallet-standard Sui signer.");
  }

  getKeyScheme(): never {
    throw new Error("getKeyScheme isn't supported for a wallet-standard Sui signer.");
  }

  getPublicKey(): never {
    throw new Error("getPublicKey isn't supported for a wallet-standard Sui signer.");
  }
}
