// Shared Pinata pinning helper for server-generated image buffers (AI logo/
// banner generation) — same IPFS pinning + gateway-URL logic as
// app/api/upload-media/route.ts (which handles user-UPLOADED files), kept
// separate rather than refactored into it to avoid touching a working,
// already-battle-tested upload path for an unrelated feature.
export async function pinBufferToIpfs(buffer: Buffer, filename: string, mime: string): Promise<{ cid: string; url: string }> {
  const jwt = process.env.PINATA_JWT;
  if (!jwt) throw new Error("Pinata not configured");

  const form = new FormData();
  // Node's Buffer types its underlying .buffer as ArrayBufferLike (which
  // includes SharedArrayBuffer), while DOM's BlobPart wants a concrete
  // ArrayBuffer — a real runtime Buffer is never actually backed by a
  // SharedArrayBuffer, so this is a type-level mismatch only.
  form.append("file", new Blob([buffer as unknown as BlobPart], { type: mime }), filename);
  form.append("pinataMetadata", JSON.stringify({ name: filename }));

  const res = await fetch("https://api.pinata.cloud/pinning/pinFileToIPFS", {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}` },
    body: form,
  });
  if (!res.ok) {
    const text = await res.text();
    console.error("Pinata upload failed:", res.status, text);
    throw new Error("Upload to IPFS failed");
  }

  const data = await res.json();
  const cid = data.IpfsHash as string;
  const rawGateway = process.env.PINATA_GATEWAY ?? "gateway.pinata.cloud";
  const gatewayBase = /^https?:\/\//.test(rawGateway) ? rawGateway : `https://${rawGateway}`;
  return { cid, url: `${gatewayBase}/ipfs/${cid}` };
}
