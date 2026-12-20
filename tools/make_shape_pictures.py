"""
Draws the pictures on the Settings > Shapes tab and writes them into src/shapePictures.ts.

The geometry copies ToolbarView.java (relayout, layoutDiamond, cornerCenters, armCenters,
layoutTetris and buildOutline): if a shape's layout changes there, change it here too and run
    python3 tools/make_shape_pictures.py
Needs numpy and Pillow. Buttons are lettered and shaded: P Pen (dark), L Lasso and E Eraser (mid),
S Settings (light), 1, 2 and 3 the custom buttons (white). The button order copies
ToolbarView.buildOrder and coreFirst.
"""
import base64, io, math, os
import numpy as np
from PIL import Image, ImageDraw, ImageFont

D, PAD = 46.0, 5.0
R = D / 2 + PAD            # outline radius around each button (hullR)
STEP = D + 4               # neighbour distance
H, V = D / 2 + 3, D * 0.92  # diamond offsets
PX = 1.2                   # picture pixels per layout unit (shown at half size)

RT = math.sqrt(3) / 2
FONT = ImageFont.load_default(size=24)
FAMILIES = ['diamond', 'diamondWide', 'block', 'line', 'corner', 'l', 'j', 'tetris']

def neighbour_links(pts):
    return [(i, j) for i in range(len(pts)) for j in range(i + 1, len(pts))
            if math.dist(pts[i], pts[j]) < STEP * 1.02]

FILL = {'P': 150, 'L': 205, 'E': 205, 'S': 235}  # P dark, L and E mid, S light, customs white

def order_line(ex):
    """ToolbarView.buildOrder: (custom 1) Pen Lasso Eraser (Settings) (custom 2, 3 or the one custom)."""
    cs = [x for x in ex if x != 'S']
    o = ([cs[0]] if len(cs) >= 2 else []) + ['P', 'L', 'E'] + (['S'] if 'S' in ex else [])
    return o + (cs[1:] if len(cs) >= 2 else cs)

def core_first(ex):
    """ToolbarView.coreFirst: Pen Lasso Eraser, then Settings and the custom buttons."""
    return ['P', 'L', 'E'] + list(ex)

def diamond(wide, ex):
    """ToolbarView.layoutDiamond: returns (labelled points, polygon count, links)."""
    if not ex:
        pts = [(-V/2, 0, 'P'), (V/2, -H, 'L'), (V/2, H, 'E')] if wide else \
              [(0, -V/2, 'P'), (H, V/2, 'E'), (-H, V/2, 'L')]
        return pts, 3, []
    rest = list(ex); fourth = 'S' if 'S' in rest else rest[0]; rest.remove(fourth)
    if wide:
        pts = [(-V, 0, 'P'), (0, -H, 'L'), (V, 0, fourth), (0, H, 'E')]
        links = []
        if len(rest) == 1: pts.append((V + STEP, 0, rest[0])); links.append((2, 4))
        if len(rest) >= 2:
            pts.append((V + STEP, 0, rest[1])); links.append((2, 4))
            pts.append((-V - STEP, 0, rest[0])); links.append((0, 5))
        if len(rest) >= 3: pts.append((V + 2 * STEP, 0, rest[2])); links.append((4, 6))
        return pts, 4, links
    if len(rest) >= 2:  # the long diamond, rows of 1, 2, 2 and 1
        y1 = STEP * RT; y2 = y1 + STEP; y3 = y2 + STEP * RT
        pts = [(0, 0, 'P'), (STEP/2, y1, 'E'), (STEP/2, y2, rest[0]), (0, y3, rest[1]),
               (-STEP/2, y2, fourth), (-STEP/2, y1, 'L')]
        links = []
        if len(rest) >= 3: pts.append((0, y3 + STEP, rest[2])); links.append((3, 6))  # tail down
        return pts, 6, links
    pts = [(0, -V, 'P'), (H, 0, 'E'), (0, V, fourth), (-H, 0, 'L')]
    links = []
    if rest: pts.append((0, V + STEP, rest[0])); links.append((2, 4))
    return pts, 4, links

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

def tetris(ex):
    names = core_first(ex); n = len(names)
    top = max(1, n - 4); bot = n - top
    if n == 3: B, T = ['L', 'E'], ['P']
    else: B, T = names[:bot], names[bot:]
    b, t = len(B), len(T)
    dy = -STEP * RT if (b - t) % 2 else -STEP
    return [((j - (b - 1) / 2) * STEP, 0, B[j]) for j in range(b)] + \
           [((j - (t - 1) / 2) * STEP, dy, T[j]) for j in range(t)]

def layout(fam, turn, ex):
    poly, links = 0, []
    if fam in (0, 1):
        pts, poly, links = diamond(fam == 1, ex)
    elif fam == 2:
        names = core_first(ex)
        pts = [((i % 2) * STEP, (i // 2) * STEP, l) for i, l in enumerate(names)]
        links = neighbour_links([p[:2] for p in pts])
    elif fam == 7:
        pts = tetris(ex); links = neighbour_links([p[:2] for p in pts])
    else:
        names = order_line(ex); n = len(names)
        c = [(i * STEP, 0) for i in range(n)] if fam == 3 else corner(n) if fam == 4 else arms(n, fam == 5)
        pts = [(x, y, l) for (x, y), l in zip(c, names)]
        links = [(i, i + 1) for i in range(n - 1)]
    out = []
    for x, y, l in pts:
        if fam == 4:
            x = -x if turn in (1, 2) else x; y = -y if turn >= 2 else y
        else:
            for _ in range(turn): x, y = -y, x
        out.append((x, y, l))
    return out, poly, links

def render(fam, turn, ex):
    lab, poly, links = layout(fam, turn, ex)
    pts = [p[:2] for p in lab]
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
    for (x, y), (_, _, l) in zip(P, lab):
        X, Y, r = x * PX, y * PX, D / 2 * PX
        dr.ellipse([X - r, Y - r, X + r, Y + r], fill=FILL.get(l, 255), outline=0, width=2)
        dr.text((X, Y), l, fill=0, font=FONT, anchor='mm')
    buf = io.BytesIO(); im.save(buf, 'PNG', optimize=True)
    return base64.b64encode(buf.getvalue()).decode(), round(w / 2), round(h / 2)

out = ['// Generated by tools/make_shape_pictures.py: pictures for Settings > Shapes. Do not edit.',
       'export const SHAPE_PICTURES: Record<string, { uri: string; w: number; h: number }> = {']
# One picture per shape, turn and set of extra buttons (S Settings, 1, 2 and 3 the custom buttons
# in the order they're turned on), keyed like 'line_0_S12'; the plain toolbar is 'line_0_'.
CONFIGS = ['', 'S', '1', 'S1', '12', 'S12', '123', 'S123']
for ex in CONFIGS:
    for fam, name in enumerate(FAMILIES):
      for turn in range(4):
        b64, w, h = render(fam, turn, ex)
        key = f'{name}_{turn}_{ex}'
        out.append(f"  '{key}': {{ uri: 'data:image/png;base64,{b64}', w: {w}, h: {h} }},")
out.append('};')
here = os.path.dirname(os.path.abspath(__file__))
open(os.path.join(here, '..', 'src', 'shapePictures.ts'), 'w').write('\n'.join(out) + '\n')
print('ok')
