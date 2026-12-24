"""Ignition X brand assets, generated from the supplied badge and banner.

Sources (committed):
  frontend/public/brand/source/ignitionx-badge.webp   1024x1024, round badge on WHITE
  frontend/public/brand/source/ignitionx-banner.webp  1280x699

The badge is cut to a transparent circle: the outer edge is measured from the
pixels (outermost non-white pixel along 360 rays from the centre, median
radius), then a supersampled circular mask feathers it by ~2px.

Outputs (frontend/public):
  brand/ignitionx-logo-{512,256,192,64,32}.png, -{512,256}.webp   transparent
  favicon.ico (16/32/48)
  apple-touch-icon.png (180, on #0A0D11)
  brand/icon-192.png, icon-512.png, icon-maskable-512.png (badge at 80% on #0A0D11)
  brand/ms-tile-{70,150,310}.png                                   browserconfig tiles
  brand/og-1200x630.jpg                                            social image from the banner
  brand/ignitionx-banner-1600.webp                                 home-page banner

Run: python scripts/gen-brand-assets.py   (needs Pillow)
"""
import math, os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, "frontend", "public")
BRAND = os.path.join(PUB, "brand")
SRC = os.path.join(BRAND, "source")
BG = (10, 13, 17, 255)  # site background #0A0D11
written = []


def save(img, path, **kw):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, **kw)
    written.append(path)


# ---- step 1: measure the badge circle and cut it out ------------------------
src = Image.open(os.path.join(SRC, "ignitionx-badge.webp")).convert("RGB")
W, H = src.size
cx, cy = (W - 1) / 2, (H - 1) / 2
px = src.load()


def is_white(p):
    return min(p) >= 238


radii = []
for a in range(360):
    t = math.radians(a)
    r = min(W, H) / 2 + 20
    while r > 0:
        x, y = cx + r * math.cos(t), cy + r * math.sin(t)
        xi, yi = int(round(x)), int(round(y))
        if 0 <= xi < W and 0 <= yi < H and not is_white(px[xi, yi]):
            break
        r -= 0.5
    radii.append(r)
radii.sort()
R = radii[len(radii) // 2]
print(f"measured circle: centre ({cx:.1f},{cy:.1f}) radius {R:.1f} (min {radii[0]:.1f}, max {radii[-1]:.1f})")
R_cut = min(R, W / 2) - 1.0  # eat the last anti-aliased light pixel so no white halo survives

SS = 4
mask = Image.new("L", (W * SS, H * SS), 0)
ImageDraw.Draw(mask).ellipse(
    [(cx - R_cut + 0.5) * SS, (cy - R_cut + 0.5) * SS, (cx + R_cut + 0.5) * SS, (cy + R_cut + 0.5) * SS], fill=255
)
mask = mask.resize((W, H), Image.LANCZOS)
badge = src.convert("RGBA")
badge.putalpha(mask)
box = (int(cx - R_cut) - 1, int(cy - R_cut) - 1, int(cx + R_cut) + 3, int(cy + R_cut) + 3)
badge = badge.crop(box)
s = max(badge.size)
sq = Image.new("RGBA", (s, s), (0, 0, 0, 0))
sq.paste(badge, ((s - badge.width) // 2, (s - badge.height) // 2))
badge = sq


def scaled(n):
    return badge.resize((n, n), Image.LANCZOS)


def on_bg(n, frac=1.0):
    canvas = Image.new("RGBA", (n, n), BG)
    k = round(n * frac)
    canvas.alpha_composite(scaled(k), ((n - k) // 2, (n - k) // 2))
    return canvas


# ---- step 2: transparent logo sizes -----------------------------------------
for n in (512, 256, 192, 64, 32):
    save(scaled(n), os.path.join(BRAND, f"ignitionx-logo-{n}.png"), optimize=True)
for n in (512, 256):
    save(scaled(n), os.path.join(BRAND, f"ignitionx-logo-{n}.webp"), quality=90, method=6)

# ---- step 3: icons ----------------------------------------------------------
save(scaled(48), os.path.join(PUB, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48)])
save(on_bg(180).convert("RGB"), os.path.join(PUB, "apple-touch-icon.png"), optimize=True)
save(on_bg(192).convert("RGB"), os.path.join(BRAND, "icon-192.png"), optimize=True)
save(on_bg(512).convert("RGB"), os.path.join(BRAND, "icon-512.png"), optimize=True)
save(on_bg(512, 0.8).convert("RGB"), os.path.join(BRAND, "icon-maskable-512.png"), optimize=True)
for n in (70, 150, 310):
    save(on_bg(n, 0.9).convert("RGB"), os.path.join(BRAND, f"ms-tile-{n}.png"), optimize=True)

# ---- step 4: banner-derived images ------------------------------------------
banner = Image.open(os.path.join(SRC, "ignitionx-banner.webp")).convert("RGB")


def cover(img, w, h):
    k = max(w / img.width, h / img.height)
    r = img.resize((math.ceil(img.width * k), math.ceil(img.height * k)), Image.LANCZOS)
    l, t = (r.width - w) // 2, (r.height - h) // 2
    return r.crop((l, t, l + w, t + h))


save(cover(banner, 1200, 630), os.path.join(BRAND, "og-1200x630.jpg"), quality=88, optimize=True)
bw = 1600
save(banner.resize((bw, round(bw * banner.height / banner.width)), Image.LANCZOS),
     os.path.join(BRAND, "ignitionx-banner-1600.webp"), quality=88, method=6)

for p in written:
    print(f"{os.path.getsize(p):>9,}  {os.path.relpath(p, ROOT)}")
