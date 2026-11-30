"""Puts a car cutout (transparent PNG) into a studio scene: seamless backdrop with a spotlight,
a glossy floor reflection mirrored about the line the tyres stand on, and a soft contact shadow.

Usage: python3 studio.py cutout.png out.jpg [dark|light] [width height]
Default size is 2160 x 2700 (Instagram 4:5 portrait at 2x)."""
import sys
import numpy as np
from PIL import Image, ImageFilter

src, dst = sys.argv[1], sys.argv[2]
theme = sys.argv[3] if len(sys.argv) > 3 else 'dark'
OW, OH = (int(sys.argv[4]), int(sys.argv[5])) if len(sys.argv) > 5 else (2160, 2700)

THEMES = {
    # wall centre, wall edge, floor near, floor far, reflection strength, shadow strength
    'dark': dict(glow=(46, 51, 60), edge=(9, 10, 13), floor_near=(6, 7, 9), floor_far=(26, 29, 35), refl=0.55, shadow=0.9),
    'light': dict(glow=(247, 248, 250), edge=(196, 200, 207), floor_near=(206, 210, 216), floor_far=(232, 234, 238), refl=0.32, shadow=0.6),
}
T = THEMES[theme]
import os
# Shots taken from above see less of a floor reflection: REFL_LEN shortens it, REFL_K weakens it.
REFL_LEN = float(os.environ.get('REFL_LEN', '1'))
T['refl'] *= float(os.environ.get('REFL_K', '1'))

# --- the car, cropped to its outline ---
car = Image.open(src).convert('RGBA')
a = np.asarray(car)[..., 3]
ys, xs = np.nonzero(a > 8)
car = car.crop((xs.min(), ys.min(), xs.max() + 1, ys.max() + 1))

# scale so the car fills ~80% of the width (or 54% of the height for tall, front-on shots)
k = min(OW * 0.80 / car.width, OH * 0.54 / car.height)
car = car.resize((round(car.width * k), round(car.height * k)), Image.LANCZOS)
C = np.asarray(car).astype(np.float32) / 255
cw, ch = car.size
alpha = C[..., 3]

# --- ground line: the lower convex hull of the car's bottom edge (where the tyres touch) ---
bottom = np.full(cw, -1.0)
solid = alpha > 0.5
for x in range(cw):
    col = np.nonzero(solid[:, x])[0]
    if len(col): bottom[x] = col.max()
pts = [(x, bottom[x]) for x in range(cw) if bottom[x] >= 0]
hull = []
for p in pts:  # monotone chain keeping the chain below all points (largest y)
    while len(hull) >= 2:
        (x1, y1), (x2, y2) = hull[-2], hull[-1]
        if (x2 - x1) * (p[1] - y1) - (y2 - y1) * (p[0] - x1) >= 0: hull.pop()
        else: break
    hull.append(p)
hx, hy = zip(*hull)
ground = np.interp(np.arange(cw), hx, hy)

# --- placement: car centred, ground line at ~66% of the frame height ---
ox = (OW - cw) // 2
gmax = ground.max()
oy = int(OH * 0.66 - gmax)

# --- backdrop: spotlight on the wall, floor getting darker towards the viewer ---
yy, xx = np.mgrid[0:OH, 0:OW].astype(np.float32)
cx, cy = OW / 2, oy + ch * 0.45
r = np.sqrt(((xx - cx) / (OW * 0.75)) ** 2 + ((yy - cy) / (OH * 0.55)) ** 2)
glow = np.clip(1 - r, 0, 1) ** 1.6
wall = np.array(T['edge']) + (np.array(T['glow']) - np.array(T['edge'])) * glow[..., None]
horizon = oy + ground.mean()
t = np.clip((yy - horizon) / (OH - horizon), 0, 1)[..., None]
floor = np.array(T['floor_far']) + (np.array(T['floor_near']) - np.array(T['floor_far'])) * t
floor = floor * (0.55 + 0.45 * glow[..., None]) + np.array(T['edge']) * 0.45 * (1 - glow[..., None])
blend = np.clip((yy - (horizon - OH * 0.05)) / (OH * 0.1), 0, 1)[..., None]   # soft cove, no hard line
bg = wall * (1 - blend) + floor * blend
out = bg / 255

def paste(layer_rgb, layer_a, x0, y0):
    h, w = layer_a.shape
    ys0, xs0 = max(0, y0), max(0, x0)
    ys1, xs1 = min(OH, y0 + h), min(OW, x0 + w)
    if ys1 <= ys0 or xs1 <= xs0: return
    la = layer_a[ys0 - y0:ys1 - y0, xs0 - x0:xs1 - x0, None]
    out[ys0:ys1, xs0:xs1] = out[ys0:ys1, xs0:xs1] * (1 - la) + layer_rgb[ys0 - y0:ys1 - y0, xs0 - x0:xs1 - x0] * la

# --- reflection: each column mirrored about the ground line, fading and softening with distance ---
gmin = np.floor(ground.min())
RH = int(ch * 0.7 + gmax - gmin)
ry = np.arange(RH, dtype=np.float32)[:, None] + gmin                  # rows from the highest ground point down
srcy = np.rint(2 * ground[None, :] - ry).astype(int)
valid = (srcy >= 0) & (srcy < ch) & (ry >= ground[None, :])
srcy = np.clip(srcy, 0, ch - 1)
cols = np.broadcast_to(np.arange(cw), srcy.shape)
R = C[srcy, cols] * valid[..., None]
dist = (ry - ground[None, :]) / (ch * 0.45 * REFL_LEN)
fade = np.clip(1 - dist, 0, 1) ** 1.8 * T['refl']
R_img = Image.fromarray((np.clip(R, 0, 1) * 255).astype(np.uint8), 'RGBA')
R_soft = np.asarray(R_img.filter(ImageFilter.GaussianBlur(max(2, ch * 0.006)))).astype(np.float32) / 255
mix = np.clip(dist * 1.5, 0, 1)[..., None]
Rm = R * (1 - mix) + R_soft * mix
paste(Rm[..., :3], Rm[..., 3] * fade, ox, oy + int(gmin))

# --- contact shadow: a squashed, blurred silhouette of the car's underside along the ground line ---
sh = np.zeros((ch + 200, cw + 400), np.float32)
for x in range(cw):
    if bottom[x] < 0: continue
    gap = ground[x] - bottom[x]                       # clearance above the floor at this column
    strength = np.clip(1 - gap / (ch * 0.08), 0, 1)
    g = int(round(ground[x]))
    sh[g + 100 - 6:g + 100 + 6, x + 200] = strength
S1 = np.asarray(Image.fromarray((sh * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(ch * 0.012))).astype(np.float32) / 255
S2 = np.asarray(Image.fromarray((sh * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(ch * 0.05))).astype(np.float32) / 255
shadow = np.clip(S1 * 2.2 + S2 * 1.4, 0, 1) * T['shadow']
paste(np.zeros(shadow.shape + (3,), np.float32), shadow, ox - 200, oy - 100)

# --- the car itself ---
paste(C[..., :3], alpha, ox, oy)

# gentle vignette
v = np.clip(1 - 0.35 * (((xx - OW / 2) / (OW / 2)) ** 2 + ((yy - OH / 2) / (OH / 2)) ** 2), 0.6, 1)[..., None]
out = out * v if theme == 'dark' else out
Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8)).save(dst, quality=95)
print('saved', dst)
