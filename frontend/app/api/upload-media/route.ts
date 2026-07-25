// app/api/upload-media/route.ts
import { NextRequest, NextResponse } from "next/server";
import { fileTypeFromBuffer } from "@/lib/file-type-lite";

const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MAX_BYTES = 5 * 1024 * 1024;

export async function POST(req: NextRequest) {
  const jwt = process.env.PINATA_JWT;
  if (!jwt) {
    return NextResponse.json({ error: "Pinata not configured" }, { status: 500 });
  }

  const formData = await req.formData();
  // Cast through a minimal local type instead of relying on the ambient
  // global `FormData` — some npm/dependency resolutions produce a merged
  // global type that's missing `.get()` even though the real runtime
  // object always has it (a `.formData()` call always returns a real
  // FormData instance regardless of what TS thinks its type is).
  const file = (formData as unknown as { get(key: string): File | string | null }).get("file");

  if (!file || !(file instanceof File)) {
    return NextResponse.json({ error: "No file provided" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "File too large (max 5MB)" }, { status: 400 });
  }

  // Fix H1 : le Content-Type déclaré par le client est ignoré — on lit les
  // vrais magic bytes du fichier pour déterminer son type réel.
  const buffer = Buffer.from(await file.arrayBuffer());
  const detected = await fileTypeFromBuffer(buffer);

  if (!detected || !ALLOWED_MIME.has(detected.mime)) {
    return NextResponse.json({ error: "File content does not match an allowed image type" }, { status: 400 });
  }

  const pinataForm = new FormData();
  pinataForm.append("file", new Blob([buffer], { type: detected.mime }), file.name);
  pinataForm.append("pinataMetadata", JSON.stringify({ name: file.name }));

  const res = await fetch("https://api.pinata.cloud/pinning/pinFileToIPFS", {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}` },
    body: pinataForm,
  });

  if (!res.ok) {
    const text = await res.text();
    console.error("Pinata upload failed:", res.status, text);
    return NextResponse.json({ error: "Upload to IPFS failed" }, { status: 502 });
  }

  const data = await res.json();
  const cid = data.IpfsHash as string;
  // PINATA_GATEWAY is configured as a bare hostname (e.g.
  // "green-cheerful-antelope-843.mypinata.cloud"), not a full URL — without
  // this normalization the stored logo/banner URL has no protocol, so the
  // browser resolves it as a path relative to hoodxchange.com instead of
  // Pinata's actual gateway, and the image silently fails to load.
  const rawGateway = process.env.PINATA_GATEWAY ?? "gateway.pinata.cloud";
  const gatewayBase = /^https?:\/\//.test(rawGateway) ? rawGateway : `https://${rawGateway}`;
  const url = `${gatewayBase}/ipfs/${cid}`;

  return NextResponse.json({ cid, url });
}
