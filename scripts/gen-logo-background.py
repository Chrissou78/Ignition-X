"""HoodXchange site background, rebuilt from the texture around the logo badge.

What the sample actually is (zoomed, see the design thread):
  - blue-charcoal board, lighter towards the top-centre, darker at the corners
  - fine HORIZONTAL brushed grain
  - single thin engraved traces (light line, dark line under it), spaced
    irregularly, 45-degree bends, long runs, some crossing, a few long
    verticals; ends simply stop, almost no pads

Outputs (in ./out):
  circuit-left.svg, circuit-right.svg   trace fields, pinned to the page edges
  brushed.svg                           horizontal grain, tiles
  bg-1920.jpg, bg-2560.jpg              the whole board rasterised (fallback / OG use)
  hx-logo*.png / .webp                  the badge alone, transparent
  hx-banner-2400.jpg                    the badge on the board, 2400x714 (X header, OG)

Run: python scripts/gen-logo-background.py  (needs Pillow + numpy)
"""
import os, random
import numpy as np
from PIL import Image, ImageDraw

OUT = os.environ.get("HX_OUT", "out")
os.makedirs(OUT, exist_ok=True)
# ---- step 1: cut the round badge out of the source artwork -----------------
# The source is the badge on a sample of the board texture; only the circle is
# the logo. Its edge was measured from the pixels (slightly elliptical).
SRC = os.environ.get("HX_SRC", os.path.join(os.path.dirname(os.path.abspath(__file__)), "hx-logo-source.webp"))
_src = Image.open(SRC).convert("RGBA")
cx, cy, rx, ry, SS = 639.8, 356.0, 336.6, 333.2, 4
_m = Image.new("L", (_src.width * SS, _src.height * SS), 0)
ImageDraw.Draw(_m).ellipse([(cx - rx) * SS, (cy - ry) * SS, (cx + rx) * SS, (cy + ry) * SS], fill=255)
_src.putalpha(_m.resize(_src.size, Image.LANCZOS))
_b = _src.crop((int(cx - rx) - 1, int(cy - ry) - 1, int(cx + rx) + 2, int(cy + ry) + 2))
_s = max(_b.size)
_sq = Image.new("RGBA", (_s, _s), (0, 0, 0, 0)); _sq.paste(_b, ((_s - _b.width) // 2, (_s - _b.height) // 2))
_sq.save(os.path.join(OUT, "hx-logo.png"), optimize=True)
for n in (512, 256, 192, 64, 32):
    _sq.resize((n, n), Image.LANCZOS).save(os.path.join(OUT, f"hx-logo-{n}.png"), optimize=True)
for n in (512, 256):
    _sq.resize((n, n), Image.LANCZOS).save(os.path.join(OUT, f"hx-logo-{n}.webp"), quality=86, method=6)

W, H = 760, 1000  # one edge strip, in its own units; x=W is the page edge (right strip)


def walk(rng, horiz, y0, min_x):
    """One trace from the page edge inward: horizontal runs joined by 45deg jogs."""
    x, y = W, y0
    pts = [(x, y)]
    for _ in range(rng.randint(2, 4)):
        run = rng.randint(70, 260)
        nx = max(min_x, x - run)
        if not free(horiz, y, nx, x):
            break
        horiz.append((y, nx, x))
        x = nx
        pts.append((x, y))
        if x <= min_x:
            break
        d = rng.choice([1, -1]) * rng.randint(18, 90)
        if not (30 < y + d < H - 30):
            d = -d
        x, y = x - abs(d), y + d
        pts.append((x, y))
    # finish with a short run so no trace ends mid-diagonal
    end = max(min_x, x - rng.randint(30, 120))
    if free(horiz, y, end, x):
        horiz.append((y, end, x))
        pts.append((end, y))
    return pts if len(pts) > 2 else None


def free(horiz, y, x1, x2, gap=9):
    """Crossings are fine (the sample has them); near-parallel overlaps are not."""
    return all(not (abs(y - hy) < gap and x1 < hx2 and x2 > hx1) for hy, hx1, hx2 in horiz)


def field(seed, bands, verticals, min_x):
    rng = random.Random(seed)
    horiz, lines = [], []
    for (ya, yb, n) in bands:
        tries = 0
        while n and tries < 200:
            tries += 1
            t = walk(rng, horiz, rng.randint(ya, yb), min_x)
            if t:
                lines.append(t)
                n -= 1
    for (vx, from_top, length) in verticals:
        y0 = 0 if from_top else H
        y1 = length if from_top else H - length
        d = rng.randint(20, 60)
        y2 = y1 + (d if from_top else -d)
        lines.append([(vx, y0), (vx, y1), (vx + d, y2), (W, y2)])
    return lines


# Right edge: a busy upper band and a lower band, like the sample's right side.
right = field(11, [(70, 330, 7), (560, 900, 6)], [(560, True, 150), (612, True, 70), (480, False, 230), (430, True, 330), (700, False, 430), (655, True, 560)], 150)
# Left edge: the sample's big lower-left field, plus a sparse top.
left_raw = field(23, [(430, 960, 9), (60, 260, 3)], [(300, False, 190), (190, True, 110), (120, True, 400), (420, False, 280)], 170)
# mirror into left-strip coordinates (x=0 is the page edge)
left = [[(W - x, y) for x, y in t] for t in left_raw]


def svg(lines, name):
    d = " ".join("M" + " L".join(f"{x:.0f} {y:.0f}" for x, y in t) for t in lines)
    # engraved: a dark groove one unit below, the lit edge on top
    body = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">'
        f'<g fill="none" stroke-linejoin="miter" stroke-width="1.1">'
        f'<path d="{d}" stroke="#000" stroke-opacity=".5" transform="translate(0 1.1)"/>'
        f'<path d="{d}" stroke="#AEB7BE" stroke-opacity=".28"/>'
        "</g></svg>"
    )
    open(os.path.join(OUT, name), "w").write(body)


svg(right, "circuit-right.svg")
svg(left, "circuit-left.svg")

# horizontal grain: slow along x, fast along y
open(os.path.join(OUT, "brushed.svg"), "w").write(
    '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480">'
    '<filter id="b" x="0" y="0"><feTurbulence type="fractalNoise" baseFrequency="0.004 0.8" numOctaves="2" seed="5" stitchTiles="stitch"/>'
    '<feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .06 0"/></filter>'
    '<rect width="100%" height="100%" filter="url(#b)"/></svg>'
)


# ---- raster, for checking against the sample and as a fallback -------------
def board(w, h):
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    cx = w / 2
    glow = np.clip(1 - np.sqrt(((xs - cx) / (w * .36)) ** 2 + ((ys - h * .02) / (h * .95)) ** 2), 0, 1) ** 1.5
    edge = np.clip(1 - np.sqrt(((xs - cx) / (w * .66)) ** 2 + ((ys - h * .40) / (h * 1.0)) ** 2), 0, 1)
    dark = np.array([7, 10, 14], np.float32)
    mid = np.array([22, 26, 32], np.float32)
    lite = np.array([40, 48, 55], np.float32)
    img = dark + (mid - dark) * edge[..., None] ** .6 + (lite - mid) * glow[..., None]
    rows = np.random.default_rng(3).normal(0, 1, h).astype(np.float32)
    rows = np.convolve(rows, np.ones(2) / 2, "same")
    streak = rows[:, None] * (0.6 + 0.4 * np.sin(xs / 37.0 + rows[:, None] * 3))  # broken horizontal streaks
    img += streak[..., None] * 1.8
    return Image.fromarray(np.clip(img, 0, 255).astype(np.uint8))


def engrave(img, lines, ox, sc):
    SS = 3
    for dy, col, a in [(1.1, (0, 0, 0), .55), (0, (174, 183, 190), .36)]:
        m = Image.new("L", (img.width * SS, img.height * SS), 0)
        d = ImageDraw.Draw(m)
        for t in lines:
            d.line([((ox + x * sc) * SS, (y * sc + dy) * SS) for x, y in t], fill=255, width=max(1, round(1.1 * sc * SS)))
        m = m.resize(img.size, Image.LANCZOS).point(lambda v: int(v * a))
        img.paste(Image.new("RGB", img.size, col), (0, 0), m)


def render(w, h):
    img = board(w, h)
    sc = h / H
    engrave(img, left, 0, sc)
    engrave(img, right, w - W * sc, sc)
    return img


for w, h in [(1920, 1080), (2560, 1080)]:
    render(w, h).save(os.path.join(OUT, f"bg-{w}.jpg"), quality=90)

# logo on the rebuilt board, same framing as the sample, for a side-by-side check
logo = Image.open(os.path.join(OUT, "hx-logo.png"))
chk = render(1280, 714)
L = logo.resize((670, 670), Image.LANCZOS)
from PIL import ImageFilter
sh = Image.new("L", chk.size, 0); ImageDraw.Draw(sh).ellipse([640-335, 357-335+10, 640+335, 357+335+10], fill=170)
sh = sh.filter(ImageFilter.GaussianBlur(18)); chk.paste(Image.new("RGB", chk.size, (0, 0, 0)), (0, 0), sh)
chk.paste(L, (640 - 335, 357 - 335), L)
# wide banner: the badge on the rebuilt board
wide = render(2400, 714); sh2 = Image.new("L", wide.size, 0)
ImageDraw.Draw(sh2).ellipse([1200-335, 357-335+10, 1200+335, 357+335+10], fill=170)
wide.paste(Image.new("RGB", wide.size, (0, 0, 0)), (0, 0), sh2.filter(ImageFilter.GaussianBlur(18)))
wide.paste(L, (1200 - 335, 357 - 335), L); wide.save(os.path.join(OUT, "hx-banner-2400.jpg"), quality=88)
chk.save(os.path.join(OUT, "check-vs-sample.jpg"), quality=90)
print("ok", len(left), len(right))


# ---- step 3: site icons and the link-preview card ---------------------------
# Written straight into the frontend's public/ when HX_PUBLIC is set, so the
# favicon set can never drift from the badge it is cut from.
from PIL import ImageFilter

PUB = os.environ.get("HX_PUBLIC")
badge = Image.open(os.path.join(OUT, "hx-logo.png"))


def on_board(size, frac):
    """Badge on the board colour — for iOS, which renders transparency black."""
    tile = Image.new("RGBA", (size, size), (10, 13, 17, 255))
    b = badge.resize((round(size * frac),) * 2, Image.LANCZOS)
    tile.paste(b, ((size - b.width) // 2, (size - b.height) // 2), b)
    return tile.convert("RGB")


def small(n):
    # A touch of sharpening keeps the ring and the X legible at favicon sizes.
    return badge.resize((n, n), Image.LANCZOS).filter(ImageFilter.UnsharpMask(radius=0.6, percent=60, threshold=0))


icons = {}
for n in (16, 32, 96):
    icons[f"favicon-{n}x{n}.png"] = small(n)
for n in (36, 48, 72, 96, 144, 192):
    icons[f"android-icon-{n}x{n}.png"] = small(n)
for n in (70, 144, 150, 310):
    icons[f"ms-icon-{n}x{n}.png"] = small(n)
for n in (57, 60, 72, 76, 114, 120, 144, 152, 180):
    icons[f"apple-icon-{n}x{n}.png"] = on_board(n, 0.9)
icons["apple-icon.png"] = on_board(192, 0.9)
icons["apple-icon-precomposed.png"] = on_board(192, 0.9)
# logo.png is what wallets (WalletConnect metadata) and the token-gate signer
# page load as "the HoodXchange icon"; keep it square and transparent.
# 512 and palettised: this file is fetched by every wallet that shows the site,
# and at 1024 in full colour it was 1.7 MB.
icons["logo.png"] = badge.resize((512, 512), Image.LANCZOS).quantize(256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.FLOYDSTEINBERG)
icons["logo.jpg"] = on_board(1024, 0.92)

og = render(1200, 630)
ob = badge.resize((540, 540), Image.LANCZOS)
sh = Image.new("L", og.size, 0)
ImageDraw.Draw(sh).ellipse([600 - 270, 315 - 270 + 12, 600 + 270, 315 + 270 + 12], fill=170)
og.paste(Image.new("RGB", og.size, (0, 0, 0)), (0, 0), sh.filter(ImageFilter.GaussianBlur(20)))
og.paste(ob, (600 - 270, 315 - 270), ob)
icons["hx-art/bg/og-1200x630.jpg"] = og

for name, img in icons.items():
    img.save(os.path.join(OUT, os.path.basename(name)), **({"quality": 88} if name.endswith(".jpg") else {"optimize": True}))
    if PUB:
        img.save(os.path.join(PUB, *name.split("/")), **({"quality": 88} if name.endswith(".jpg") else {"optimize": True}))

ico = [small(n) for n in (16, 32, 48)]
ico[2].save(os.path.join(OUT, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48)], append_images=ico[:2])
if PUB:
    ico[2].save(os.path.join(PUB, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48)], append_images=ico[:2])
print("icons", len(icons) + 1)
