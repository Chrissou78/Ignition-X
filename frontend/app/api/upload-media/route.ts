// app/api/upload-media/route.ts
import { NextRequest, NextResponse } from "next/server";

export async function POST(req: NextRequest) {
  const jwt = process.env.PINATA_JWT;
  if (!jwt) {
    return NextResponse.json({ error: "Pinata not configured" }, { status: 500 });
  }

  const formData = await req.formData();
  const file = formData.get("file");

  if (!file || !(file instanceof File)) {
    return NextResponse.json({ error: "No file provided" }, { status: 400 });
  }

  // Basic guardrails — reject anything that isn't clearly an image,
  // and cap size to keep uploads fast and pinning costs predictable.
  if (!file.type.startsWith("image/")) {
    return NextResponse.json({ error: "Only image uploads are allowed" }, { status: 400 });
  }
  const MAX_BYTES = 5 * 1024 * 1024; // 5 MB
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "File too large (max 5MB)" }, { status: 400 });
  }

  const pinataForm = new FormData();
  pinataForm.append("file", file, file.name);
  pinataForm.append(
    "pinataMetadata",
    JSON.stringify({ name: file.name })
  );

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

  const gatewayBase = process.env.PINATA_GATEWAY ?? "https://gateway.pinata.cloud";
  const url = `${gatewayBase}/ipfs/${cid}`;

  return NextResponse.json({ cid, url });
}
