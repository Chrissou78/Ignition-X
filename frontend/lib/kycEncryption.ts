// frontend/lib/kycEncryption.ts
// Field-level encryption for KYC PII at rest — same approach Qwilon's
// encryptField() takes (D:\Frontend\RWA-Experts\rwa-WebApp), reimplemented
// here rather than ported verbatim since it's a handful of lines built on
// Node's own crypto module, no external dependency to carry over. AES-256-GCM,
// one env-var key (KYC_PII_ENCRYPTION_KEY, 32 raw bytes as a hex string),
// random IV per field so identical plaintexts don't produce identical
// ciphertexts. Server-only — never imported from a "use client" file.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12; // 96-bit IV, the standard/recommended size for GCM

function getKey(): Buffer {
  const hex = process.env.KYC_PII_ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error("KYC_PII_ENCRYPTION_KEY must be set to a 64-character hex string (32 bytes)");
  }
  return Buffer.from(hex, "hex");
}

// Packed as base64(iv) + ":" + base64(authTag) + ":" + base64(ciphertext) —
// self-contained, no separate column needed for the IV/tag.
export function encryptField(plaintext: string): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, getKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString("base64")}:${authTag.toString("base64")}:${ciphertext.toString("base64")}`;
}

export function decryptField(packed: string): string {
  const [ivB64, tagB64, ciphertextB64] = packed.split(":");
  if (!ivB64 || !tagB64 || !ciphertextB64) throw new Error("Malformed encrypted field");
  const decipher = createDecipheriv(ALGORITHM, getKey(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(ciphertextB64, "base64")), decipher.final()]);
  return plaintext.toString("utf8");
}
