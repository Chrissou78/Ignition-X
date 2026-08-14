// app/api/nft/upload-collection/route.ts
//
// Turns a pile of images (and, optionally, the creator's own metadata JSON)
// into a real ERC-721 metadata directory, so a creator never has to know
// what a CID is.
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
//
// Images can also come from a folder the creator already pinned themselves
// (`imagesBaseUri`), in which case step 1 is skipped entirely and only the
// metadata directory is pinned here.
import { NextRequest, NextResponse } from "next/server";
import { fileTypeFromBuffer } from "@/lib/file-type-lite";
import { assignTraits, TraitDefinition } from "@/lib/traitAssignment";

const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MAX_BYTES_PER_FILE = 5 * 1024 * 1024;
// Guards the request against a creator dropping a 10k-piece generative set
// into a single serverless invocation, which would time out well before it
// finished uploading. Bigger sets need the paste-a-CID path instead.
const MAX_FILES = 200;
const MAX_METADATA_BYTES = 4 * 1024 * 1024;
// Per-field caps on IMPORTED metadata. The JSON here is written by whoever
// uploads it and then served to every wallet and marketplace that reads the
// collection, so it gets the same "assume hostile input" treatment as
// extra_socials — bounded lengths, known keys only, vetted URL schemes.
const MAX_STR = 2000;
const MAX_ATTRS = 100;

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif"]);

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

/** ipfs:// or https:// only — no data:, no javascript:, no bare paths. */
function safeUri(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > MAX_STR) return null;
  return /^(ipfs:\/\/|https:\/\/)/i.test(s) ? s : null;
}

function safeStr(v: unknown): string | undefined {
  if (typeof v === "string") return v.slice(0, MAX_STR);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return undefined;
}

type TokenMeta = {
  name?: string;
  description?: string;
  image?: string;
  external_url?: string;
  animation_url?: string;
  attributes?: { trait_type: string; value: string; display_type?: string }[];
};

/** Keeps only the fields the ERC-721 metadata standard actually defines,
 *  each bounded — anything else the creator's JSON carried is dropped
 *  rather than passed through unexamined. */
function sanitizeTokenMeta(raw: unknown, index: number): TokenMeta {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Metadata entry ${index} isn't a JSON object`);
  }
  const o = raw as Record<string, unknown>;
  const out: TokenMeta = {};

  const name = safeStr(o.name);
  if (name) out.name = name;
  const description = safeStr(o.description);
  if (description) out.description = description;

  const image = safeUri(o.image);
  if (image) out.image = image;
  const externalUrl = safeUri(o.external_url ?? o.externalUrl);
  if (externalUrl) out.external_url = externalUrl;
  const animationUrl = safeUri(o.animation_url ?? o.animationUrl);
  if (animationUrl) out.animation_url = animationUrl;

  if (Array.isArray(o.attributes)) {
    const attrs: NonNullable<TokenMeta["attributes"]> = [];
    for (const a of o.attributes.slice(0, MAX_ATTRS)) {
      if (!a || typeof a !== "object") continue;
      const ao = a as Record<string, unknown>;
      const traitType = safeStr(ao.trait_type ?? ao.traitType);
      const value = safeStr(ao.value);
      if (traitType === undefined || value === undefined) continue;
      const entry: { trait_type: string; value: string; display_type?: string } = { trait_type: traitType, value };
      const displayType = safeStr(ao.display_type ?? ao.displayType);
      if (displayType) entry.display_type = displayType;
      attrs.push(entry);
    }
    if (attrs.length > 0) out.attributes = attrs;
  }

  return out;
}

/** Accepts either shape a creator is likely to have:
 *   - ONE file holding an array (or {tokens:[…]} / {metadata:[…]}) in mint order
 *   - MANY files named 0.json, 1.json, … (ordered by the number in the name) */
async function parseImportedMetadata(files: File[]): Promise<TokenMeta[]> {
  const total = files.reduce((n, f) => n + f.size, 0);
  if (total > MAX_METADATA_BYTES) throw new Error("Metadata JSON is too large (max 4MB total)");

  if (files.length === 1) {
    const text = await files[0].text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("Metadata file isn't valid JSON");
    }
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as any)?.tokens)
        ? (parsed as any).tokens
        : Array.isArray((parsed as any)?.metadata)
          ? (parsed as any).metadata
          : null;
    if (!arr) {
      // A single non-array file is a single token's metadata — valid for a 1/1.
      return [sanitizeTokenMeta(parsed, 0)];
    }
    return (arr as unknown[]).map((entry, i) => sanitizeTokenMeta(entry, i));
  }

  // Many files: order by the leading number in each filename, NOT by the
  // browser's file-input order, which isn't guaranteed to be numeric
  // ("10.json" sorts before "2.json" lexically).
  const numbered = files.map((f) => {
    const m = /^(\d+)\./.exec(f.name);
    if (!m) throw new Error(`Metadata file "${f.name}" must be named <tokenId>.json (0.json, 1.json, …)`);
    return { idx: Number(m[1]), file: f };
  });
  numbered.sort((a, b) => a.idx - b.idx);
  for (const [i, entry] of numbered.entries()) {
    if (entry.idx !== i) throw new Error(`Metadata files must be numbered 0…N with no gaps (missing ${i}.json)`);
  }
  const out: TokenMeta[] = [];
  for (const { file, idx } of numbered) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      throw new Error(`"${file.name}" isn't valid JSON`);
    }
    out.push(sanitizeTokenMeta(parsed, idx));
  }
  return out;
}

export async function POST(req: NextRequest) {
  const jwt = process.env.PINATA_JWT;
  if (!jwt) return NextResponse.json({ error: "Pinata not configured" }, { status: 500 });

  const formData = await req.formData();
  const fd = formData as unknown as { getAll(k: string): (File | string)[]; get(k: string): File | string | null };

  const files = fd.getAll("files").filter((f): f is File => f instanceof File);
  const metadataFiles = fd.getAll("metadata").filter((f): f is File => f instanceof File);
  const name = String(fd.get("name") ?? "").trim() || "Untitled";
  const description = String(fd.get("description") ?? "").trim();

  // Images the creator already pinned elsewhere: we don't re-upload them,
  // we just point each token's `image` at `<imagesBaseUri><i>.<ext>`.
  // Traits defined in the create form: [{ name, values: [{ value, weight }] }].
  // Each token gets one value per trait, drawn by weight — see
  // lib/traitAssignment.ts for why uniqueness is best-effort rather than
  // guaranteed.
  let traits: TraitDefinition[] = [];
  const rawTraits = String(fd.get("traits") ?? "").trim();
  if (rawTraits) {
    try {
      const parsed = JSON.parse(rawTraits);
      if (!Array.isArray(parsed)) throw new Error("traits must be an array");
      traits = parsed
        .map((t: any) => ({
          name: String(t?.name ?? "").slice(0, MAX_STR),
          values: Array.isArray(t?.values)
            ? t.values
                .slice(0, MAX_ATTRS)
                .map((v: any) => ({ value: String(v?.value ?? "").slice(0, MAX_STR), weight: Number(v?.weight) || 0 }))
                .filter((v: { value: string }) => v.value.length > 0)
            : [],
        }))
        .filter((t: TraitDefinition) => t.name.trim().length > 0 && t.values.length > 0)
        .slice(0, MAX_ATTRS);
    } catch {
      return NextResponse.json({ error: "Traits were not valid JSON" }, { status: 400 });
    }
  }

  const rawImagesBase = String(fd.get("imagesBaseUri") ?? "").trim();
  const imagesExtRaw = String(fd.get("imagesExt") ?? "png").trim().toLowerCase().replace(/^\./, "");
  const declaredCount = Number(String(fd.get("count") ?? "").trim() || "0");

  let imagesBaseUri = "";
  if (rawImagesBase) {
    if (!safeUri(rawImagesBase)) {
      return NextResponse.json({ error: "Images folder link must start with ipfs:// or https://" }, { status: 400 });
    }
    if (!IMAGE_EXTS.has(imagesExtRaw)) {
      return NextResponse.json({ error: `Unsupported image extension "${imagesExtRaw}"` }, { status: 400 });
    }
    imagesBaseUri = rawImagesBase.endsWith("/") ? rawImagesBase : `${rawImagesBase}/`;
  }

  if (files.length > MAX_FILES) {
    return NextResponse.json(
      { error: `Too many images (max ${MAX_FILES}). For a larger set, upload the metadata folder yourself and paste its CID instead.` },
      { status: 400 }
    );
  }

  let imported: TokenMeta[] | null = null;
  if (metadataFiles.length > 0) {
    try {
      imported = await parseImportedMetadata(metadataFiles);
    } catch (err: any) {
      return NextResponse.json({ error: err?.message ?? "Metadata import failed" }, { status: 400 });
    }
    if (imported.length === 0) return NextResponse.json({ error: "Metadata import produced no tokens" }, { status: 400 });
    if (imported.length > MAX_FILES) {
      return NextResponse.json({ error: `Too many metadata entries (max ${MAX_FILES})` }, { status: 400 });
    }
  }

  // Where each token's art comes from, in priority order: an image uploaded
  // here > the creator's already-pinned folder > an `image` field inside the
  // imported metadata. At least one of those has to exist.
  if (files.length === 0 && !imagesBaseUri && !imported?.some((m) => m.image)) {
    return NextResponse.json(
      { error: "Provide images to upload, a link to an images folder, or metadata that already carries image links" },
      { status: 400 }
    );
  }
  if (files.length > 0 && imported && imported.length !== files.length) {
    return NextResponse.json(
      { error: `Metadata has ${imported.length} entries but ${files.length} image${files.length === 1 ? "" : "s"} were selected — they must match one-to-one, in mint order` },
      { status: 400 }
    );
  }

  const count = files.length || imported?.length || declaredCount;
  if (count <= 0) {
    return NextResponse.json({ error: "Can't tell how many tokens to generate — set a supply or import metadata" }, { status: 400 });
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
    // tokenIds start at 0 (LaunchNFT's lowest id is 0 in every mint mode), so
    // filenames are 0-based and must line up index-for-index with mint order.
    const imagesCid = validated.length
      ? await pinDirectory(
          jwt,
          "images",
          validated.map((v, i) => ({ path: `${i}.${v.ext}`, body: new Blob([v.buf as unknown as BlobPart], { type: v.mime }) }))
        )
      : null;

    function imageFor(i: number): string | undefined {
      if (imagesCid) return `ipfs://${imagesCid}/${i}.${validated[i].ext}`;
      if (imagesBaseUri) return `${imagesBaseUri}${i}.${imagesExtRaw}`;
      return imported?.[i]?.image;
    }

    // Generated once for the whole collection so the draw is coherent across
    // tokens (uniqueness is tracked across the set, not per token).
    const generatedTraits = traits.length > 0 ? assignTraits(traits, count) : [];

    const metadataCid = await pinDirectory(
      jwt,
      "metadata",
      Array.from({ length: count }, (_, i) => {
        const base = imported?.[i];
        const doc: TokenMeta = {
          // Imported values win where present; the generated defaults are
          // only a fallback so a token is never left nameless.
          ...base,
          name: base?.name ?? `${name} #${i}`,
          description: base?.description ?? description,
          // ipfs:// rather than a gateway URL on purpose — the gateway a
          // reader prefers is their business, and a hardcoded one becomes a
          // single point of failure for the collection's art forever.
          image: imageFor(i),
        };
        // Imported metadata wins where it already carries attributes — an
        // explicit per-token file is a stronger statement of intent than a
        // generated draw.
        if (!base?.attributes?.length && generatedTraits[i]?.attributes.length) {
          doc.attributes = generatedTraits[i].attributes;
        }
        if (!doc.image) delete doc.image;
        return { path: `${i}.json`, body: new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }) };
      })
    );

    const firstImage = imageFor(0);
    return NextResponse.json({
      baseURI: `ipfs://${metadataCid}/`,
      metadataCid,
      imagesCid,
      count,
      importedMetadata: imported?.length ?? 0,
      generatedTraits: generatedTraits.length > 0 ? traits.length : 0,
      // Handy for the UI to show a real preview without resolving ipfs://
      previewUrl: firstImage?.startsWith("ipfs://")
        ? `${gatewayBase()}/ipfs/${firstImage.slice("ipfs://".length)}`
        : firstImage ?? null,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "IPFS upload failed" }, { status: 500 });
  }
}
