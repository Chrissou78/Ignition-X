// app/api/nft/upload-collection/route.ts
//
// Turns a pile of images into a real ERC-721 metadata directory, so a
// creator never has to know what a CID is.
//
// Why this exists: LaunchNFT builds tokenURI as `baseURI + tokenId +
// ".json"`, which only resolves if baseURI points at a DIRECTORY holding
// 0.json, 1.json, … Until now the create form hardcoded baseURI to "",
// so every collection made through the UI returned "0.json" — a relative
// URI with no host — and per-token art simply didn't work.
//
// Two pins, in order:
//   1. the images, as one directory      -> ipfs://<imagesCid>/<i>.<ext>
//   2. the metadata JSON, as one directory -> ipfs://<metadataCid>/<i>.json
// The second has to come after the first, because each JSON's `image`
// field needs the images CID.
import { NextRequest, NextResponse } from "next/server";
import { fileTypeFromBuffer } from "@/lib/file-type-lite";

const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MAX_BYTES_PER_FILE = 5 * 1024 * 1024;
// Guards the request against a creator dropping a 10k-piece generative set
// into a single serverless invocation, which would time out well before it
// finished uploading. Bigger sets need the paste-a-CID path instead.
const MAX_FILES = 200;

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

function gatewayBase(): string {
  const raw = process.env.PINATA_GATEWAY ?? "gateway.pinata.cloud";
  return /^https?:\/\//.test(raw) ? raw : `https://${raw}`;
}

async function pinDirectory(jwt: string, folder: string, entries: { path: string; body: Blob }[]): Promise<string> {
  const form = new FormData();
  for (const e of entries) {
    // A common `folder/` prefix on every filepath is what makes Pinata
    // return a DIRECTORY cid rather than one cid per file.
    form.append("file", e.body, `${folder}/${e.path}`);
  }
  form.append("pinataMetadata", JSON.stringify({ name: folder }));

  const res = await fetch("https://api.pinata.cloud/pinning/pinFileToIPFS", {
    method: "POST",
    headers: { Authorization: `Bearer ${jwt}` },
    body: form,
  });
  if (!res.ok) {
    const text = await res.text();
    console.error("Pinata directory pin failed:", res.status, text);
    throw new Error("IPFS upload failed");
  }
  const data = await res.json();
  return data.IpfsHash as string;
}

export async function POST(req: NextRequest) {
  const jwt = process.env.PINATA_JWT;
  if (!jwt) return NextResponse.json({ error: "Pinata not configured" }, { status: 500 });

  const formData = await req.formData();
  const fd = formData as unknown as { getAll(k: string): (File | string)[]; get(k: string): File | string | null };

  const files = fd.getAll("files").filter((f): f is File => f instanceof File);
  const name = String(fd.get("name") ?? "").trim() || "Untitled";
  const description = String(fd.get("description") ?? "").trim();

  if (files.length === 0) return NextResponse.json({ error: "No images provided" }, { status: 400 });
  if (files.length > MAX_FILES) {
    return NextResponse.json(
      { error: `Too many images (max ${MAX_FILES}). For a larger set, upload the metadata folder yourself and paste its CID instead.` },
      { status: 400 }
    );
  }

  // Validate everything BEFORE pinning anything — a rejection halfway
  // through would otherwise leave a half-uploaded directory pinned and
  // paid for, with no way for the caller to reference or clean it up.
  const validated: { buf: Buffer; ext: string; mime: string }[] = [];
  for (const [i, file] of files.entries()) {
    if (file.size > MAX_BYTES_PER_FILE) {
      return NextResponse.json({ error: `Image ${i + 1} is too large (max 5MB each)` }, { status: 400 });
    }
    const buf = Buffer.from(await file.arrayBuffer());
    // Magic bytes, not the client-declared Content-Type — same reasoning as
    // upload-media's own check.
    const detected = await fileTypeFromBuffer(buf);
    if (!detected || !ALLOWED_MIME.has(detected.mime)) {
      return NextResponse.json({ error: `Image ${i + 1} isn't a supported image type` }, { status: 400 });
    }
    validated.push({ buf, ext: EXT_BY_MIME[detected.mime], mime: detected.mime });
  }

  try {
    // tokenIds start at 0 (LaunchNFT mints `totalMinted++`), so filenames
    // are 0-based and must line up index-for-index with mint order.
    const imagesCid = await pinDirectory(
      jwt,
      "images",
      validated.map((v, i) => ({ path: `${i}.${v.ext}`, body: new Blob([v.buf as unknown as BlobPart], { type: v.mime }) }))
    );

    const metadataCid = await pinDirectory(
      jwt,
      "metadata",
      validated.map((v, i) => {
        const doc = {
          name: `${name} #${i}`,
          description,
          // ipfs:// rather than a gateway URL on purpose — the gateway a
          // reader prefers is their business, and a hardcoded one becomes a
          // single point of failure for the collection's art forever.
          image: `ipfs://${imagesCid}/${i}.${v.ext}`,
        };
        return { path: `${i}.json`, body: new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }) };
      })
    );

    return NextResponse.json({
      baseURI: `ipfs://${metadataCid}/`,
      metadataCid,
      imagesCid,
      count: validated.length,
      // Handy for the UI to show a real preview without resolving ipfs://
      previewUrl: `${gatewayBase()}/ipfs/${imagesCid}/0.${validated[0].ext}`,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "IPFS upload failed" }, { status: 500 });
  }
}
