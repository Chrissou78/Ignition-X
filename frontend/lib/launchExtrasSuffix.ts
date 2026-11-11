// The banner and extra links of a V2 launch, carried in the launch transaction itself, so they are saved like the logo
// with no second signature.
//
// The logo, description and main links are TokenInfo fields stored on-chain; the banner and extra links have no field
// there. Anything the server stores must come from the creator, never from whoever calls an endpoint first (a phishing
// banner on a fresh token), and the proof used to be a separate wallet signature after the launch. The launch
// transaction is already signed by the creator, so the extras ride in it: appended after the ABI-encoded call data,
// which Solidity ignores (trailing calldata is not read by createToken). The server reads them back from that
// transaction once it has checked it is the creator's successful launch of this token on our factory
// (/api/launch-metadata/sync). Layout, read from the end: utf-8 JSON | uint16 JSON length | magic "IGX1".

import { bytesToHex, hexToBytes, type Hex } from "viem";

export interface LaunchExtras {
  bannerUrl?: string;
  extraSocials?: { platform: string; url: string; label?: string; icon?: string }[];
}

const MAGIC = new TextEncoder().encode("IGX1");
/** Kept small: it is calldata the creator pays for, and a bounded read on the server. */
export const MAX_EXTRAS_BYTES = 2048;

/** The calldata suffix for the extras, or undefined when there are none. Throws when they do not fit. */
export function encodeLaunchExtras(extras: LaunchExtras): Hex | undefined {
  const body: LaunchExtras = {};
  if (extras.bannerUrl) body.bannerUrl = extras.bannerUrl;
  if (extras.extraSocials && extras.extraSocials.length > 0) body.extraSocials = extras.extraSocials;
  if (!body.bannerUrl && !body.extraSocials) return undefined;
  const json = new TextEncoder().encode(JSON.stringify(body));
  if (json.length > MAX_EXTRAS_BYTES) throw new Error("The banner link and extra links are too long to save with the launch.");
  const out = new Uint8Array(json.length + 2 + MAGIC.length);
  out.set(json, 0);
  out[json.length] = json.length >> 8;
  out[json.length + 1] = json.length & 0xff;
  out.set(MAGIC, json.length + 2);
  return bytesToHex(out);
}

/** The extras appended to a transaction's input, or null when it carries none (or anything malformed). */
export function decodeLaunchExtras(input: Hex): LaunchExtras | null {
  let bytes: Uint8Array;
  try {
    bytes = hexToBytes(input);
  } catch {
    return null;
  }
  const n = bytes.length;
  if (n < MAGIC.length + 2) return null;
  for (let i = 0; i < MAGIC.length; i++) if (bytes[n - MAGIC.length + i] !== MAGIC[i]) return null;
  const len = (bytes[n - MAGIC.length - 2] << 8) | bytes[n - MAGIC.length - 1];
  const start = n - MAGIC.length - 2 - len;
  if (len === 0 || len > MAX_EXTRAS_BYTES || start < 4) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes.subarray(start, start + len)));
    if (!parsed || typeof parsed !== "object") return null;
    const out: LaunchExtras = {};
    if (typeof parsed.bannerUrl === "string") out.bannerUrl = parsed.bannerUrl;
    if (Array.isArray(parsed.extraSocials)) {
      out.extraSocials = parsed.extraSocials
        .filter((s: unknown) => s && typeof s === "object" && typeof (s as any).platform === "string" && typeof (s as any).url === "string")
        .map((s: any) => ({
          platform: s.platform,
          url: s.url,
          ...(typeof s.label === "string" ? { label: s.label } : {}),
          ...(typeof s.icon === "string" ? { icon: s.icon } : {}),
        }));
    }
    return out;
  } catch {
    return null;
  }
}
