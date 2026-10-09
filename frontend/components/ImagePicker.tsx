"use client";

// Extracted from app/[chain]/create/page.tsx so the token-edit panel
// (components/token/EditMetadataPanel.tsx) can reuse the exact same
// upload/validation UI instead of duplicating it.
import { useEffect, useState } from "react";

async function getImageDimensions(file: File): Promise<{ width: number; height: number }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = objectUrl;
    });
    return { width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

// 2% tolerance — enough to absorb a pixel or two of rounding from whatever
// tool exported the image, not enough to let an actually-mismatched crop
// (e.g. 4:3 passed off as 3:1) through.
const ASPECT_RATIO_TOLERANCE = 0.02;

// The same limits /api/upload-media enforces (it checks the file's real bytes). Checked here too so a file it
// would refuse is caught when picked, not after the launch transaction, when the banner upload runs.
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function matchesAspectRatio(width: number, height: number, aspectRatio: number): boolean {
  return Math.abs(width / height - aspectRatio) / aspectRatio <= ASPECT_RATIO_TOLERANCE;
}

export function ImagePicker({
  label,
  file,
  onChange,
  aspect,
  aspectRatio,
  ratioLabel,
}: {
  label: string;
  file: File | null;
  onChange: (f: File | null) => void;
  aspect: string;
  aspectRatio: number;
  ratioLabel: string;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Create the blob URL once per file change (not on every re-render, which
  // happens every second from the cooldown timer on the create page) —
  // otherwise the <img> src keeps getting swapped out before the browser
  // finishes loading it.
  useEffect(() => {
    if (!file) { setPreview(null); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // Images are rejected outright rather than auto-cropped — a silent crop
  // can cut off part of the artwork the user didn't intend to lose, so the
  // ratio requirement is enforced strictly and the user re-exports/crops
  // it themselves instead.
  const handleFile = async (f: File | null) => {
    if (!f) { onChange(null); setError(null); return; }
    if (!ALLOWED_IMAGE_TYPES.has(f.type)) {
      setError(`Must be PNG, JPEG, WebP or GIF${f.type ? ` (this file is ${f.type.replace("image/", "").toUpperCase()})` : ""}.`);
      onChange(null);
      return;
    }
    if (f.size > MAX_IMAGE_BYTES) {
      setError(`Must be 5 MB or less — this image is ${(f.size / 1024 / 1024).toFixed(1)} MB. Export it smaller and re-upload.`);
      onChange(null);
      return;
    }
    try {
      const { width, height } = await getImageDimensions(f);
      if (!matchesAspectRatio(width, height, aspectRatio)) {
        setError(`Must be ${ratioLabel} — this image is ${width}×${height}. Crop it to that ratio and re-upload.`);
        onChange(null);
        return;
      }
      setError(null);
      onChange(f);
    } catch {
      setError("Couldn't read this image — try a different file.");
      onChange(null);
    }
  };

  return (
    <div>
      <label className="text-sm text-muted block mb-1">{label}</label>
      <p className="text-[11px] text-muted mb-1">Must be exactly {ratioLabel}, PNG, JPEG, WebP or GIF, 5 MB max.</p>
      <label
        className={`block ${aspect} border border-dashed border-line rounded-lg cursor-pointer bg-bg-2 overflow-hidden flex items-center justify-center hover:border-silver transition-colors`}
      >
        {preview ? (
          <img src={preview} className="w-full h-full object-cover" alt={label} />
        ) : (
          <span className="text-muted text-xs">Click to upload</span>
        )}
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          onChange={(e) => handleFile(e.target.files?.[0] ?? null)}
        />
      </label>
      {error && <p className="text-xs text-red-400 mt-1">{error}</p>}
    </div>
  );
}
