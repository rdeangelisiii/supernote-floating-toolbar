"""
Draws the pictures on the Settings > Shapes tab and writes them into src/shapePictures.ts.

The geometry copies ToolbarView.java (relayout, layoutDiamond, cornerCenters, armCenters,
layoutTetris and buildOutline): if a shape's layout changes there, change it here too and run
    python3 tools/make_shape_pictures.py
Needs numpy and Pillow. The Pen's button is shaded so the picture shows which way the shape goes.
"""
import base64, io, math, os
import numpy as np
from PIL import Image, ImageDraw

D, PAD = 46.0, 5.0
R = D / 2 + PAD            # outline radius around each button (hullR)
STEP = D + 4               # neighbour distance
H, V = D / 2 + 3, D * 0.92  # diamond offsets
PX = 1.2                   # picture pixels per layout unit (shown at half size)

RT = math.sqrt(3) / 2
FAMILIES = ['diamond', 'diamondWide', 'block', 'line', 'corner', 'l', 'j', 'tetris']

def neighbour_links(pts):
    return [(i, j) for i in range(len(pts)) for j in range(i + 1, len(pts))
            if math.dist(pts[i], pts[j]) < STEP * 1.02]

def diamond(wide, n):
    """Returns (points, pen index, polygon count, links), before turning. Pen is point 0."""
    if n < 4:
        pts = [(-V/2, 0), (V/2, -H), (V/2, H)] if wide else [(0, -V/2), (H, V/2), (-H, V/2)]
        return pts, 0, 3, []
    links = []
    if wide:
        pts = [(-V, 0), (0, -H), (V, 0), (0, H)]
        if n >= 5: pts.append((V + STEP, 0)); links.append((2, 4))
        if n >= 6: pts.append((-V - STEP, 0)); links.append((0, 5))
    else:
        pts = [(0, -V), (H, 0), (0, V), (-H, 0)]
        if n == 5: pts.append((0, V + STEP)); links.append((2, 4))
        if n >= 6:
            pts += [(-STEP / 2, V + STEP * RT), (STEP / 2, V + STEP * RT)]
            links += [(2, 4), (2, 5), (4, 5)]
    return pts, 0, 4, links

def corner(n):
    c, m = [], n // 2
    for i in range(n):
        if n % 2: c.append(((m - i) * STEP, 0) if i < m else (0, (i - m) * STEP))
        else:
            g = STEP / math.sqrt(2)
            c.append((g + (m - 1 - i) * STEP, 0) if i <= m - 1 else (0, g + (i - m) * STEP))
    return c

def arms(n, l):
    a = n - 1 - (n - 1) // 2 if l else (n - 1) // 2
    c = []
    for i in range(n):
        k = i - a
        if l: c.append((0, k * STEP) if k <= 0 else (k * STEP, 0))
        else: c.append((k * STEP, 0) if k <= 0 else (0, -k * STEP))
    return c

def tetris(n):
    top = max(1, n - 4); bot = n - top
    dy = -STEP * RT if (bot - top) % 2 else -STEP
    pts = [((j - (bot - 1) / 2) * STEP, 0) for j in range(bot)]
    pts += [((j - (top - 1) / 2) * STEP, dy) for j in range(top)]
    return pts, bot  # the Pen is first in the top row

def layout(fam, turn, n):
    poly, links, pen = 0, [], 0
    if fam in (0, 1):
        pts, pen, poly, links = diamond(fam == 1, n)
    elif fam == 2:
        pts = [((i % 2) * STEP, (i // 2) * STEP) for i in range(n)]; links = neighbour_links(pts)
    elif fam == 7:
        pts, pen = tetris(n); links = neighbour_links(pts)
    else:
        pts = [(i * STEP, 0) for i in range(n)] if fam == 3 else corner(n) if fam == 4 else arms(n, fam == 5)
        links = [(i, i + 1) for i in range(n - 1)]
    out = []
    for x, y in pts:
        if fam == 4:
            x = -x if turn in (1, 2) else x; y = -y if turn >= 2 else y
        else:
            for _ in range(turn): x, y = -y, x
        out.append((x, y))
    return out, pen, poly, links

def render(fam, turn, n):
    pts, pen, poly, links = layout(fam, turn, n)
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
    m = R + 4
    ox, oy = -min(xs) + m, -min(ys) + m
    w, h = max(xs) - min(xs) + 2 * m, max(ys) - min(ys) + 2 * m
    W, Hh = int(math.ceil(w * PX)), int(math.ceil(h * PX))
    yy, xx = np.mgrid[0:Hh, 0:W] / PX
    P = [(x + ox, y + oy) for x, y in pts]
    mask = np.zeros((Hh, W), bool)
    for x, y in P: mask |= (xx - x) ** 2 + (yy - y) ** 2 <= R * R
    seg = list(links)
    if poly:
        seg += [(i, (i + 1) % poly) for i in range(poly)]
        # polygon interior (convex)
        cx = sum(P[i][0] for i in range(poly)) / poly; cy = sum(P[i][1] for i in range(poly)) / poly
        inside = np.ones((Hh, W), bool)
        for i in range(poly):
            (ax, ay), (bx, by) = P[i], P[(i + 1) % poly]
            side = lambda X, Y: (bx - ax) * (Y - ay) - (by - ay) * (X - ax)
            sgn = 1 if side(cx, cy) >= 0 else -1
            inside &= sgn * side(xx, yy) >= 0
        mask |= inside
    for a, b in seg:
        (ax, ay), (bx, by) = P[a], P[b]
        vx, vy = bx - ax, by - ay; L2 = vx * vx + vy * vy
        tt = np.clip(((xx - ax) * vx + (yy - ay) * vy) / L2, 0, 1)
        mask |= (xx - ax - tt * vx) ** 2 + (yy - ay - tt * vy) ** 2 <= R * R
    inner = mask.copy()
    k = 2
    for dy in (-k, 0, k):
        for dx in (-k, 0, k): inner &= np.roll(np.roll(mask, dy, 0), dx, 1)
    img = np.full((Hh, W), 255, np.uint8); img[mask & ~inner] = 0
    im = Image.fromarray(img); dr = ImageDraw.Draw(im)
    for i, (x, y) in enumerate(P):
        X, Y, r = x * PX, y * PX, D / 2 * PX
        dr.ellipse([X - r, Y - r, X + r, Y + r], fill=170 if i == pen else 255, outline=0, width=2)
    buf = io.BytesIO(); im.save(buf, 'PNG', optimize=True)
    return base64.b64encode(buf.getvalue()).decode(), round(w / 2), round(h / 2)

out = ['// Generated by tools/make_shape_pictures.py: pictures for Settings > Shapes. Do not edit.',
       'export const SHAPE_PICTURES: Record<string, { uri: string; w: number; h: number }> = {']
for n in (3, 4, 5, 6):
    for fam, name in enumerate(FAMILIES):
      for turn in range(4):
        b64, w, h = render(fam, turn, n)
        key = f'{name}_{turn}_{n}'
        out.append(f"  '{key}': {{ uri: 'data:image/png;base64,{b64}', w: {w}, h: {h} }},")
out.append('};')
here = os.path.dirname(os.path.abspath(__file__))
open(os.path.join(here, '..', 'src', 'shapePictures.ts'), 'w').write('\n'.join(out) + '\n')
print('ok')
