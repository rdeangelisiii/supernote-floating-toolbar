package com.sntoolbar;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.CornerPathEffect;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PointF;
import android.graphics.RectF;
import android.os.Handler;
import android.os.Looper;
import android.view.MotionEvent;
import android.view.View;

/**
 * The floating toolbar: one rounded outline around round buttons.
 * Its shape (see the SHAPE notes below) is chosen in Settings, or by ToolbarModule from where it
 * sits on the screen (Automatic). Black on white, no animation, for e-ink.
 */
@SuppressLint("ViewConstructor")
final class ToolbarView extends View {

    static final String PEN = "pen";
    static final String LASSO = "lasso";
    static final String ERASER = "eraser";
    static final String SETTINGS = "settings";

    interface Listener {
        void onButtonTap(String button);
        /** Finger long press started a drag. */
        void onDragStart();
        /** New window position while dragging. */
        void onDragMove(int windowX, int windowY);
        void onDragEnd();
        /** A finger held still on the toolbar for HOLD_SETTINGS_MS: open Settings. */
        void onHoldSettings();
        /** The pen is hovering over (or touching) the toolbar, or has left it. */
        void onPenNear(boolean near);
    }

    private static final float[] SCALES = {0.8f, 1.0f, 1.25f};
    private static final long LONG_PRESS_MS = 500;
    private static final long HOLD_SETTINGS_MS = 2000;
    private boolean holdSettings = true;

    void setHoldForSettings(boolean on) {
        holdSettings = on;
    }

    // Hold to open Settings: a finger held still for 2 s, whatever the move mode. In long-press mode
    // the drag has already started by then; it's cancelled (the toolbar hasn't moved) and the lift
    // that follows doesn't tap a button.
    private final Runnable holdFired = this::holdSettingsFired;

    private void holdSettingsFired() {
        if (dragging) {
            dragging = false;
            invalidate();
            listener.onDragEnd();
        }
        moved = true;
        downButton = null;
        listener.onHoldSettings();
    }

    private final float dp;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());

    private int sizeLevel = 1;
    private boolean showSettings = true;
    /** How a finger moves the toolbar. */
    static final int MOVE_DRAG = 0, MOVE_LONG_PRESS = 1, MOVE_LOCKED = 2;
    private int moveMode = MOVE_DRAG;
    private String penLabel = "";
    private int penType = PEN_NEEDLE;
    private String activeTool;

    static final int PEN_NEEDLE = 10;
    static final int PEN_INK = 16;
    static final int PEN_MARKER = 11;
    static final int PEN_CALLIGRAPHY = 15;

    private int penColor = 0; // NOTE raw color: 0 black, -101 dark gray, -102 light gray, 254 white

    // Layout, in view pixels.
    private float d;      // button diameter
    private float hullR;  // outline radius around each button centre
    /** Button names in toolbar order (Pen, Lasso, Eraser, custom buttons, Settings). */
    private String[] order = {PEN, LASSO, ERASER, SETTINGS};

    /**
     * Shapes: a family turned 0-3 quarter turns clockwise, numbered family * 4 + turn.
     *   Diamond:      Pen on top. 5th button below the bottom one; a 6th makes it two side by side
     *                 under the bottom one (a fish tail). The tail can point up instead (tailUp).
     *   Wide diamond: Pen on the left. 5th button right of the right one, 6th left of the Pen.
     *   Block:        two buttons across, rows going down; the outline follows the buttons.
     *   Line:         a row with the Pen on the left (turn 1: a column with the Pen on top).
     *   Full corner:  an elbow with equal arms. Odd count: one button on the bend (hard corner);
     *                 even: the two middle ones diagonally across it (soft corner). Turns 0-3 are
     *                 the top-left, top-right, bottom-right and bottom-left corners, the Pen always
     *                 at the end of the top or bottom arm.
     *   L:            a hard corner, the Pen at the end of the long arm (the letter L at turn 0).
     *   J:            a hard corner, the Pen at the end of the short arm (the letter J at turn 0).
     *                 With an odd count both arms are equal, so L and J are mirror images.
     *   Tetris:       a bottom row of up to 4 with Settings in its middle, and the rest (Pen first)
     *                 in a row centred above it (pointing up at turn 0).
     * With 3 buttons the diamonds are triangles (pointing up, and to the left).
     */
    static final int FAM_DIAMOND = 0, FAM_WIDE = 1, FAM_BLOCK = 2, FAM_LINE = 3, FAM_CORNER = 4,
            FAM_L = 5, FAM_J = 6, FAM_TETRIS = 7;
    static final int SHAPE_COUNT = 32;

    static int shapeOf(int family, int turn) {
        return family * 4 + (turn & 3);
    }

    static final int SHAPE_DIAMOND = 0;
    private int shape = SHAPE_DIAMOND;
    /** Diamond with a tail: the tail goes up (toolbar in the lower half) or down. */
    private boolean tailUp = false;

    void setShape(int newShape) {
        if (newShape < 0 || newShape >= SHAPE_COUNT) newShape = SHAPE_DIAMOND;
        if (shape == newShape) return;
        shape = newShape;
        relayout();
        requestLayout();
        invalidate();
    }

    int shape() {
        return shape;
    }

    void setTailUp(boolean up) {
        if (tailUp == up) return;
        tailUp = up;
        relayout();
        requestLayout();
        invalidate();
    }

    // ---------------------------------------------------------------- custom buttons
    // Up to two buttons the user sets up in Settings. JS sends what each one shows; what a tap
    // does is decided in JS (the tap reports the button's id, "custom1" or "custom2").

    private static final class Custom {
        String id, position, icon, label, eraser, text;
        int penType, penColor;
    }

    private Custom[] customs = new Custom[0];

    /** [{id, position: afterPen|afterLasso|afterEraser|end, icon: pen|eraser|text, ...}] */
    void setCustoms(String json) {
        java.util.List<Custom> list = new java.util.ArrayList<>();
        try {
            org.json.JSONArray a = new org.json.JSONArray(json == null ? "[]" : json);
            for (int i = 0; i < a.length(); i++) {
                org.json.JSONObject o = a.getJSONObject(i);
                Custom c = new Custom();
                c.id = o.optString("id");
                c.position = o.optString("position", "end");
                c.icon = o.optString("icon", "text");
                c.label = o.optString("label", "");
                c.eraser = o.optString("eraser", "spot");
                c.text = o.optString("text", "?");
                c.penType = o.optInt("penType", PEN_NEEDLE);
                c.penColor = o.optInt("penColor", 0);
                list.add(c);
            }
        } catch (Exception ignored) {
        }
        customs = list.toArray(new Custom[0]);
        relayout();
        requestLayout();
        invalidate();
    }

    private Custom custom(String id) {
        for (Custom c : customs) if (c.id.equals(id)) return c;
        return null;
    }

    /** Toolbar order: Pen, Lasso, Eraser with each custom button after its chosen tool, Settings last. */
    private String[] buildOrder() {
        java.util.List<String> l = new java.util.ArrayList<>(java.util.Arrays.asList(PEN, LASSO, ERASER));
        String[][] anchors = {{"afterPen", PEN}, {"afterLasso", LASSO}, {"afterEraser", ERASER}};
        for (String[] a : anchors) {
            int at = l.indexOf(a[1]) + 1;
            for (Custom c : customs) if (c.position.equals(a[0])) l.add(at++, c.id);
        }
        for (Custom c : customs) {
            if (!c.position.equals("afterPen") && !c.position.equals("afterLasso") && !c.position.equals("afterEraser")) l.add(c.id);
        }
        if (showSettings) l.add(SETTINGS);
        return l.toArray(new String[0]);
    }
    private PointF[] centers = new PointF[0];
    private int viewW, viewH;
    private final Path hull = new Path();

    private final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint white = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);

    // Touch state.
    private String downButton;
    private float downRawX, downRawY;
    private int downWinX, downWinY;
    private boolean dragging;
    private boolean moved;
    private int windowX, windowY;
    private final Runnable startDrag = this::beginDrag;

    // Blocks ink on the toolbar only for strokes that start on it.
    private final PenNearTracker pen = new PenNearTracker(main, this::penNear);

    private void penNear(boolean near) {
        listener.onPenNear(near);
    }

    int hoverEventCount() {
        return pen.eventCount();
    }

    @Override
    public boolean onHoverEvent(MotionEvent ev) {
        return pen.onHover(ev) || super.onHoverEvent(ev);
    }

    private void beginDrag() {
        dragging = true;
        invalidate();
        listener.onDragStart();
    }

    ToolbarView(Context ctx, Listener listener) {
        super(ctx);
        this.listener = listener;
        dp = ctx.getResources().getDisplayMetrics().density;
        stroke.setStyle(Paint.Style.STROKE);
        stroke.setColor(0xFF000000);
        stroke.setStrokeJoin(Paint.Join.ROUND);
        stroke.setStrokeCap(Paint.Cap.ROUND);
        fill.setStyle(Paint.Style.FILL);
        fill.setColor(0xFF000000);
        white.setStyle(Paint.Style.FILL);
        white.setColor(0xFFFFFFFF);
        text.setColor(0xFF000000);
        text.setTextAlign(Paint.Align.CENTER);
        relayout();
    }

    /** The tool in use ("pen", "lasso", "eraser" or null): its button gets a thick ring. */
    void setActiveTool(String tool) {
        if (tool == null ? activeTool == null : tool.equals(activeTool)) return;
        activeTool = tool;
        invalidate();
    }

    void setPenType(int type) {
        penType = type;
        invalidate();
    }

    void setPenColor(int color) {
        penColor = color;
        invalidate();
    }

    private boolean eraserRegion = false;

    /** Show the Region Eraser icon on the eraser button instead of the regular one. */
    void setEraserRegion(boolean region) {
        if (eraserRegion == region) return;
        eraserRegion = region;
        invalidate();
    }

    /** Screen color for NOTE's raw pen color. */
    private static int argbOf(int raw) {
        switch (raw) {
            case -101: return 0xFF5A5A5A; // dark gray
            case -102: return 0xFFAAAAAA; // light gray
            case 254: return 0xFFFFFFFF;  // white
            default: return 0xFF000000;
        }
    }

    void configure(int sizeLevel, boolean showSettings, int moveMode, String penLabel) {
        this.sizeLevel = Math.max(0, Math.min(2, sizeLevel));
        this.showSettings = showSettings;
        this.moveMode = moveMode;
        this.penLabel = penLabel == null ? "" : penLabel;
        relayout();
        requestLayout();
        invalidate();
    }

    void setWindowPosition(int x, int y) {
        windowX = x;
        windowY = y;
    }

    int viewWidth() { return viewW; }

    /** Clear space between the view's edge and the outer edge of its outline, in pixels. */
    int edgeInset() {
        return Math.max(0, Math.round(2 * dp - 0.75f * dp));
    }
    int viewHeight() { return viewH; }

    /** Edges joined by capsules in line shapes and tails (index pairs into centers). */
    private int[][] links = new int[0][];
    /** Compact shapes: how many of the first centers form the outline polygon (the rest are a tail). */
    private int polyCount = 0;

    private static final float RT = (float) (Math.sqrt(3) / 2); // height of a triangle of side 1

    private void relayout() {
        float s = SCALES[sizeLevel];
        d = 46 * dp * s;
        float pad = 5 * dp * s;
        hullR = d / 2 + pad;
        float step = d + 4 * dp * s; // centre distance of neighbouring buttons
        String[] names = buildOrder();
        int n = names.length;
        int fam = shape / 4, turn = shape % 4;
        java.util.List<PointF> pts = new java.util.ArrayList<>();
        java.util.List<String> nm = new java.util.ArrayList<>();
        java.util.List<int[]> lk = new java.util.ArrayList<>();
        polyCount = 0;
        if (fam == FAM_DIAMOND || fam == FAM_WIDE) {
            layoutDiamond(names, fam == FAM_WIDE, step, s, pts, nm, lk);
        } else if (fam == FAM_BLOCK) {
            for (int i = 0; i < n; i++) add(pts, nm, names[i], (i % 2) * step, (i / 2) * step);
            neighbourLinks(pts, step, lk);
        } else if (fam == FAM_TETRIS) {
            layoutTetris(names, step, pts, nm);
            neighbourLinks(pts, step, lk);
        } else {
            PointF[] c = fam == FAM_LINE ? rowCenters(n, step)
                    : fam == FAM_CORNER ? cornerCenters(n, step) : armCenters(n, step, fam == FAM_L);
            for (int i = 0; i < n; i++) {
                pts.add(c[i]);
                nm.add(names[i]);
                if (i + 1 < n) lk.add(new int[]{i, i + 1});
            }
        }
        // Turn the shape. A Full corner is mirrored into each corner instead, so the Pen stays at
        // the end of the top or bottom arm.
        for (PointF p : pts) {
            if (fam == FAM_CORNER) {
                p.set(turn == 1 || turn == 2 ? -p.x : p.x, turn >= 2 ? -p.y : p.y);
            } else {
                for (int r = 0; r < turn; r++) p.set(-p.y, p.x); // a quarter turn clockwise
            }
        }
        PointF[] c = pts.toArray(new PointF[0]);
        order = nm.toArray(new String[0]);
        links = lk.toArray(new int[0][]);
        float minX = Float.MAX_VALUE, minY = Float.MAX_VALUE, maxX = -Float.MAX_VALUE, maxY = -Float.MAX_VALUE;
        for (PointF p : c) {
            minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
            minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
        }
        float margin = 2 * dp;
        float ox = -minX + hullR + margin, oy = -minY + hullR + margin;
        for (PointF p : c) p.offset(ox, oy);
        centers = c;
        viewW = (int) Math.ceil(maxX - minX + 2 * (hullR + margin));
        viewH = (int) Math.ceil(maxY - minY + 2 * (hullR + margin));
        buildOutline();
        stroke.setStrokeWidth(1.5f * dp);
        text.setTextSize(10 * dp * s);
    }

    /** Links every pair of buttons exactly one step apart (Block and Tetris outlines). */
    private static void neighbourLinks(java.util.List<PointF> pts, float step, java.util.List<int[]> lk) {
        for (int i = 0; i < pts.size(); i++) {
            for (int j = i + 1; j < pts.size(); j++) {
                PointF a = pts.get(i), b = pts.get(j);
                if (Math.hypot(a.x - b.x, a.y - b.y) < step * 1.02f) lk.add(new int[]{i, j});
            }
        }
    }

    /**
     * Diamonds (before turning). Polygon points go round the outline in order (the outline needs
     * that). With 4+ buttons the polygon is Pen, Lasso, Eraser and the 4th button (Settings, or
     * the first custom button without it); the 5th and 6th are added as described above.
     */
    private void layoutDiamond(String[] names, boolean wide, float step, float s, java.util.List<PointF> pts,
                               java.util.List<String> nm, java.util.List<int[]> lk) {
        float h = d / 2 + 3 * dp * s;  // short offset (side buttons of the tall diamond)
        float v = d * 0.92f;           // long offset (top/bottom buttons of the tall diamond)
        if (names.length < 4) {
            if (wide) {
                add(pts, nm, PEN, -v / 2, 0); add(pts, nm, LASSO, v / 2, -h); add(pts, nm, ERASER, v / 2, h);
            } else {
                add(pts, nm, PEN, 0, -v / 2); add(pts, nm, ERASER, h, v / 2); add(pts, nm, LASSO, -h, v / 2);
            }
            polyCount = 3;
            return;
        }
        java.util.List<String> rest = new java.util.ArrayList<>(java.util.Arrays.asList(names));
        rest.remove(PEN); rest.remove(LASSO); rest.remove(ERASER);
        String fourth = rest.contains(SETTINGS) ? SETTINGS : rest.get(0);
        rest.remove(fourth);
        polyCount = 4;
        if (wide) {
            add(pts, nm, PEN, -v, 0); add(pts, nm, LASSO, 0, -h); add(pts, nm, fourth, v, 0); add(pts, nm, ERASER, 0, h);
            if (rest.size() >= 1) { add(pts, nm, rest.get(0), v + step, 0); lk.add(new int[]{2, 4}); }
            if (rest.size() >= 2) { add(pts, nm, rest.get(1), -v - step, 0); lk.add(new int[]{0, 5}); }
            return;
        }
        add(pts, nm, PEN, 0, -v); add(pts, nm, ERASER, h, 0); add(pts, nm, fourth, 0, v); add(pts, nm, LASSO, -h, 0);
        float dir = tailUp ? -1 : 1;
        int a = tailUp ? 0 : 2; // the button the tail hangs from
        if (rest.size() == 1) {
            add(pts, nm, rest.get(0), 0, dir * (v + step));
            lk.add(new int[]{a, 4});
        } else if (rest.size() >= 2) {
            float y = dir * (v + step * RT);
            add(pts, nm, rest.get(0), -step / 2, y); add(pts, nm, rest.get(1), step / 2, y);
            lk.add(new int[]{a, 4}); lk.add(new int[]{a, 5}); lk.add(new int[]{4, 5});
        }
    }

    private static void add(java.util.List<PointF> pts, java.util.List<String> nm, String name, float x, float y) {
        pts.add(new PointF(x, y));
        nm.add(name);
    }

    /** A row, the Pen on the left. */
    private static PointF[] rowCenters(int n, float step) {
        PointF[] c = new PointF[n];
        for (int i = 0; i < n; i++) c[i] = new PointF(i * step, 0);
        return c;
    }

    /**
     * Full corner in the top-left: one arm along the top going right, one along the left going
     * down, the Pen at the far end of the top arm.
     */
    private static PointF[] cornerCenters(int n, float step) {
        PointF[] c = new PointF[n];
        int m = n / 2;
        for (int i = 0; i < n; i++) {
            if (n % 2 == 1) {
                // odd: the middle button on the bend, the others split along the two arms
                c[i] = i < m ? new PointF((m - i) * step, 0) : new PointF(0, (i - m) * step);
            } else {
                // even: the two middle buttons diagonally across the bend, exactly step apart
                float g = step / (float) Math.sqrt(2);
                c[i] = i <= m - 1 ? new PointF(g + (m - 1 - i) * step, 0) : new PointF(0, g + (i - m) * step);
            }
        }
        return c;
    }

    /**
     * L and J: a hard corner (a button on the bend). L: the Pen arm is the long one, going up from
     * the bend, and the foot goes right. J: the Pen arm is the short foot, left of the bend, and
     * the long arm goes up. With an uneven split the extra button is on the long arm.
     */
    private static PointF[] armCenters(int n, float step, boolean l) {
        int a = l ? n - 1 - (n - 1) / 2 : (n - 1) / 2; // buttons before the bend
        PointF[] c = new PointF[n];
        for (int i = 0; i < n; i++) {
            int k = i - a; // below 0 before the bend, 0 on it, above 0 after it
            if (l) c[i] = k <= 0 ? new PointF(0, k * step) : new PointF(k * step, 0);
            else c[i] = k <= 0 ? new PointF(k * step, 0) : new PointF(0, -k * step);
        }
        return c;
    }

    /**
     * Tetris (pointing up): a bottom row of up to 4 buttons with Settings in its middle, and the
     * rest in a row centred above it, the Pen first. When the two rows differ by an odd number the
     * top buttons sit in the notches between the bottom ones; otherwise directly above them.
     */
    private void layoutTetris(String[] names, float step, java.util.List<PointF> pts, java.util.List<String> nm) {
        int n = names.length;
        int top = Math.max(1, n - 4), bot = n - top;
        java.util.List<String> others = new java.util.ArrayList<>(java.util.Arrays.asList(names));
        others.remove(PEN);
        boolean hasSettings = others.remove(SETTINGS);
        int fromOthers = Math.max(0, Math.min(others.size(), bot - (hasSettings ? 1 : 0)));
        java.util.List<String> bottom = new java.util.ArrayList<>(others.subList(0, fromOthers));
        java.util.List<String> upper = new java.util.ArrayList<>();
        upper.add(PEN);
        upper.addAll(others.subList(fromOthers, others.size()));
        if (hasSettings) bottom.add((bottom.size() + 1) / 2, SETTINGS); // the middle of the row
        int b = bottom.size(), t = upper.size();
        float dy = (b - t) % 2 != 0 ? -step * RT : -step;
        for (int j = 0; j < b; j++) add(pts, nm, bottom.get(j), (j - (b - 1) / 2f) * step, 0);
        for (int j = 0; j < t; j++) add(pts, nm, upper.get(j), (j - (t - 1) / 2f) * step, dy);
    }

    /**
     * The outline. Compact shapes: their polygon of buttons grown by hullR. Then every link (line
     * shapes, tails) adds a capsule hullR wide, and every button a circle, so the outline follows
     * the buttons tightly: the same gap everywhere, sharp inside bends.
     */
    private void buildOutline() {
        Path u = new Path();
        if (polyCount > 0) {
            buildHull(polyCount);
            u.set(hull);
        }
        for (int i = polyCount; i < centers.length; i++) {
            Path circle = new Path();
            circle.addCircle(centers[i].x, centers[i].y, hullR, Path.Direction.CW);
            u.op(circle, Path.Op.UNION);
        }
        if (polyCount == 0) {
            for (PointF p : centers) {
                Path circle = new Path();
                circle.addCircle(p.x, p.y, hullR, Path.Direction.CW);
                u.op(circle, Path.Op.UNION);
            }
        }
        for (int[] e : links) {
            PointF p = centers[e[0]], q = centers[e[1]];
            float ex = q.x - p.x, ey = q.y - p.y, len = (float) Math.hypot(ex, ey);
            if (len <= 0) continue;
            float nx = -ey / len * hullR, ny = ex / len * hullR;
            Path band = new Path();
            band.moveTo(p.x + nx, p.y + ny);
            band.lineTo(q.x + nx, q.y + ny);
            band.lineTo(q.x - nx, q.y - ny);
            band.lineTo(p.x - nx, p.y - ny);
            band.close();
            u.op(band, Path.Op.UNION);
        }
        hull.set(u);
    }

    /** Outline hugging the first n buttons: their polygon grown by hullR (lines plus corner arcs). */
    private void buildHull(int n) {
        hull.reset();
        float[] normalDeg = new float[n]; // outward normal of edge i -> i+1
        float cx = 0, cy = 0;
        for (int i = 0; i < n; i++) { cx += centers[i].x; cy += centers[i].y; }
        cx /= n; cy /= n;
        for (int i = 0; i < n; i++) {
            PointF a = centers[i], b = centers[(i + 1) % n];
            // Edge normal, flipped if needed so it points away from the centroid.
            float ex = b.x - a.x, ey = b.y - a.y;
            float nx = ey, ny = -ex;
            float mx = (a.x + b.x) / 2 - cx, my = (a.y + b.y) / 2 - cy;
            if (nx * mx + ny * my < 0) { nx = -nx; ny = -ny; }
            normalDeg[i] = (float) Math.toDegrees(Math.atan2(ny, nx));
        }
        for (int i = 0; i < n; i++) {
            PointF p = centers[i];
            float start = normalDeg[(i - 1 + n) % n];
            float sweep = normalDeg[i] - start;
            while (sweep <= 0) sweep += 360;
            while (sweep > 360) sweep -= 360;
            RectF oval = new RectF(p.x - hullR, p.y - hullR, p.x + hullR, p.y + hullR);
            hull.arcTo(oval, start, sweep, i == 0);
        }
        hull.close();
    }

    @Override
    protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        setMeasuredDimension(viewW, viewH);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        canvas.drawPath(hull, white);
        float outline = dragging ? 3f * dp : 1.5f * dp;
        stroke.setStrokeWidth(outline);
        canvas.drawPath(hull, stroke);
        stroke.setStrokeWidth(1.2f * dp);
        for (int i = 0; i < order.length; i++) {
            PointF c = centers[i];
            canvas.drawCircle(c.x, c.y, d / 2, white);
            boolean active = order[i].equals(activeTool);
            stroke.setStrokeWidth(active ? 3.5f * dp * SCALES[sizeLevel] : 1.2f * dp);
            canvas.drawCircle(c.x, c.y, active ? d / 2 - 1.2f * dp : d / 2, stroke);
            stroke.setStrokeWidth(1.2f * dp);
            drawIcon(canvas, order[i], c.x, c.y);
            // Pen, Lasso and Eraser open options on a second tap; Settings and custom buttons don't.
            if (PEN.equals(order[i]) || LASSO.equals(order[i]) || ERASER.equals(order[i])) drawMoreMark(canvas, c.x, c.y);
        }
    }

    // ---------------------------------------------------------------- icons

    private void drawIcon(Canvas canvas, String which, float cx, float cy) {
        float s = d * 0.46f; // icon box size
        switch (which) {
            case PEN: drawPen(canvas, cx, cy, s); break;
            case LASSO: drawLasso(canvas, cx, cy, s); break;
            case ERASER: drawEraser(canvas, cx, cy, s, eraserRegion); break;
            case SETTINGS: drawGear(canvas, cx, cy, s); break;
            default: drawCustom(canvas, custom(which), cx, cy, s); break;
        }
    }

    /** A custom button: its pen (nib and size), its eraser, or a short symbol for its action. */
    private void drawCustom(Canvas canvas, Custom c, float cx, float cy, float s) {
        if (c == null) return;
        if ("pen".equals(c.icon)) {
            boolean label = !c.label.isEmpty();
            PenIcon.draw(canvas, cx, label ? cy - s * 0.16f : cy, s, c.penType, c.penColor, dp);
            if (label) canvas.drawText(c.label, cx, cy + s * 0.80f, text);
            stroke.setStrokeWidth(1.2f * dp);
        } else if ("rotate".equals(c.icon)) {
            // Rotate: three quarters of a circle with an arrowhead, turning clockwise.
            float r = s * 0.34f;
            stroke.setStrokeWidth(1.8f * dp);
            RectF o = new RectF(cx - r, cy - r, cx + r, cy + r);
            canvas.drawArc(o, -60, 290, false, stroke);
            double a = Math.toRadians(230); // the arrowhead at the arc's end, pointing clockwise
            float ex = cx + (float) Math.cos(a) * r, ey = cy + (float) Math.sin(a) * r;
            float tx = (float) -Math.sin(a), ty = (float) Math.cos(a); // clockwise direction there
            float l = s * 0.22f;
            Path head = new Path();
            head.moveTo(ex + tx * l, ey + ty * l);                          // tip
            head.lineTo(ex - ty * l * 0.6f, ey + tx * l * 0.6f);            // one side
            head.lineTo(ex + ty * l * 0.6f, ey - tx * l * 0.6f);            // other side
            head.close();
            canvas.drawPath(head, fill);
            stroke.setStrokeWidth(1.2f * dp);
        } else if ("eraser".equals(c.icon)) {
            drawEraser(canvas, cx, cy, s, "region".equals(c.eraser));
            if ("stroke".equals(c.eraser)) canvas.drawText("S", cx + s * 0.55f, cy - s * 0.35f, text);
        } else {
            Paint t = new Paint(text);
            t.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
            t.setTextSize(c.text.length() > 2 ? s * 0.42f : s * 0.70f);
            Paint.FontMetrics fm = t.getFontMetrics();
            canvas.drawText(c.text, cx, cy - (fm.ascent + fm.descent) / 2, t);
        }
    }

    /**
     * NOTE's pen icons: a filled nib pointing down-left, drawn along the diagonal.
     * Needle: sharp tip and a thin line. Ink: rounded ball tip. Marker: wide chisel with a
     * small loop. The size label sits under it, as in NOTE's toolbar.
     */
    private void drawPen(Canvas canvas, float cx, float cy, float s) {
        boolean label = !penLabel.isEmpty();
        float y = label ? cy - s * 0.16f : cy;
        PenIcon.draw(canvas, cx, y, s, penType, penColor, dp);
        if (label) {
            canvas.drawText(penLabel, cx, cy + s * 0.80f, text);
        }
        stroke.setStrokeWidth(1.2f * dp);
    }

    /** Small filled triangle in the lower-right of a button: it has more options. */
    private void drawMoreMark(Canvas canvas, float cx, float cy) {
        float r = d / 2;
        float x0 = cx + r * 0.56f, y0 = cy + r * 0.56f, l = r * 0.22f;
        Path t = new Path();
        t.moveTo(x0, y0);
        t.lineTo(x0 - l, y0);
        t.lineTo(x0, y0 - l);
        t.close();
        canvas.drawPath(t, fill);
    }

    /**
     * NOTE's lasso icon: a ring of round dots open at the lower left, a "+" inside it, and a
     * small rope knot with a short tail where the ring is open.
     */
    private void drawLasso(Canvas canvas, float cx, float cy, float s) {
        float ox = cx + s * 0.08f, oy = cy - s * 0.08f, r = s * 0.36f;
        float dot = s * 0.05f;
        for (int a = 0; a < 360; a += 30) {
            if (a >= 105 && a <= 165) continue; // open at the lower left (screen angles, y down)
            double rad = Math.toRadians(a);
            canvas.drawCircle(ox + (float) Math.cos(rad) * r, oy + (float) Math.sin(rad) * r, dot, fill);
        }
        stroke.setStrokeWidth(1.6f * dp);
        float p = s * 0.13f;
        canvas.drawLine(ox - p, oy, ox + p, oy, stroke);
        canvas.drawLine(ox, oy - p, ox, oy + p, stroke);
        // knot and tail
        float kx = cx - s * 0.27f, ky = cy + s * 0.20f, kr = s * 0.09f;
        stroke.setStrokeWidth(1.5f * dp);
        canvas.drawCircle(kx, ky, kr, stroke);
        Path tail = new Path();
        tail.moveTo(kx + kr * 0.3f, ky + kr);
        tail.quadTo(kx + kr * 0.2f, ky + kr * 2.2f, kx - kr * 0.9f, ky + kr * 2.6f);
        canvas.drawPath(tail, stroke);
        stroke.setStrokeWidth(1.2f * dp);
    }

    /** NOTE's regular eraser: outlined tilted block, split near the tip, with a line under it. */
    private void drawEraser(Canvas canvas, float cx, float cy, float s, boolean region) {
        float y = cy - s * 0.08f;
        canvas.save();
        canvas.rotate(-45, cx, y);
        float w = s * 0.86f, h = s * 0.44f, rr = s * 0.07f;
        RectF body = new RectF(cx - w / 2, y - h / 2, cx + w / 2, y + h / 2);
        stroke.setStrokeWidth(1.6f * dp);
        canvas.drawRoundRect(body, rr, rr, white);
        canvas.drawRoundRect(body, rr, rr, stroke);
        float split = cx - w / 2 + w * 0.40f;
        canvas.drawLine(split, y - h / 2, split, y + h / 2, stroke);
        canvas.restore();
        if (region) {
            // Placeholder Region Eraser mark (until we have Supernote's own icon): a dashed loop
            // around the eraser's tip, in place of the underline.
            Paint dash = new Paint(stroke);
            dash.setStrokeWidth(1.4f * dp);
            dash.setPathEffect(new android.graphics.DashPathEffect(new float[]{2.2f * dp, 1.8f * dp}, 0));
            RectF loop = new RectF(cx - s * 0.58f, cy + s * 0.02f, cx + s * 0.06f, cy + s * 0.52f);
            canvas.drawOval(loop, dash);
            return;
        }
        stroke.setStrokeWidth(1.8f * dp);
        float ly = cy + s * 0.44f;
        canvas.drawLine(cx - s * 0.46f, ly, cx + s * 0.30f, ly, stroke);
        stroke.setStrokeWidth(1.2f * dp);
    }

    /** The system Settings gear: 8 rounded teeth, outlined, with a round centre hole. */
    private void drawGear(Canvas canvas, float cx, float cy, float s) {
        int teeth = 8;
        float rOut = s * 0.50f, rIn = s * 0.38f;
        Path g = new Path();
        double step = 2 * Math.PI / teeth;
        double half = step / 2;
        for (int i = 0; i < teeth; i++) {
            double a = i * step - Math.PI / 2;
            double[] angs = {a - half, a - half * 0.50, a - half * 0.32, a + half * 0.32, a + half * 0.50};
            float[] rads = {rIn, rIn, rOut, rOut, rIn};
            for (int j = 0; j < angs.length; j++) {
                float x = cx + (float) (Math.cos(angs[j]) * rads[j]);
                float y = cy + (float) (Math.sin(angs[j]) * rads[j]);
                if (i == 0 && j == 0) g.moveTo(x, y); else g.lineTo(x, y);
            }
        }
        g.close();
        Paint gear = new Paint(stroke);
        gear.setStrokeWidth(1.8f * dp);
        gear.setPathEffect(new CornerPathEffect(s * 0.05f));
        canvas.drawPath(g, gear);
        canvas.drawCircle(cx, cy, s * 0.17f, gear);
    }

    // ---------------------------------------------------------------- touch

    /** The button whose circle contains x/y, or null: taps outside every circle do nothing. */
    private String buttonAt(float x, float y) {
        float r = d / 2;
        for (int i = 0; i < order.length; i++) {
            float dx = x - centers[i].x, dy = y - centers[i].y;
            if (dx * dx + dy * dy <= r * r) return order[i];
        }
        return null;
    }

    @SuppressLint("ClickableViewAccessibility")
    @Override
    public boolean onTouchEvent(MotionEvent ev) {
        pen.onTouch(ev);
        int tool = ev.getToolType(0);
        boolean finger = tool == MotionEvent.TOOL_TYPE_FINGER;
        float slop = (finger ? 12 : 6) * dp;
        switch (ev.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                if (tool == MotionEvent.TOOL_TYPE_STYLUS) {
                    // The pen never drags, so act the moment it touches: a quick, light tap that
                    // lifts at once (or skids) still counts. Only a touch inside a button's circle
                    // does anything (the outline and the space inside a corner bend don't).
                    downButton = null;
                    moved = true; // its lift must not tap again
                    String b = buttonAt(ev.getX(), ev.getY());
                    if (b != null) listener.onButtonTap(b);
                    return true;
                }
                downButton = buttonAt(ev.getX(), ev.getY());
                downRawX = ev.getRawX();
                downRawY = ev.getRawY();
                downWinX = windowX;
                downWinY = windowY;
                dragging = false;
                moved = false;
                // Only a finger moves the toolbar, never the pen. In long-press mode a ½ s hold
                // starts the drag; in drag mode moving the finger past the slop does.
                if (finger && moveMode == MOVE_LONG_PRESS) main.postDelayed(startDrag, LONG_PRESS_MS);
                if (finger && holdSettings) main.postDelayed(holdFired, HOLD_SETTINGS_MS);
                return true; // consume everything inside the toolbar window
            case MotionEvent.ACTION_MOVE: {
                float dx = ev.getRawX() - downRawX, dy = ev.getRawY() - downRawY;
                if (dx * dx + dy * dy > slop * slop) main.removeCallbacks(holdFired); // moved: no hold
                if (dragging) {
                    listener.onDragMove(downWinX + Math.round(dx), downWinY + Math.round(dy));
                } else if (!moved && dx * dx + dy * dy > slop * slop) {
                    moved = true;
                    main.removeCallbacks(startDrag);
                    if (finger && moveMode == MOVE_DRAG) {
                        beginDrag();
                        listener.onDragMove(downWinX + Math.round(dx), downWinY + Math.round(dy));
                    }
                }
                return true;
            }
            case MotionEvent.ACTION_UP:
                main.removeCallbacks(startDrag);
                main.removeCallbacks(holdFired);
                if (dragging) {
                    dragging = false;
                    invalidate();
                    listener.onDragEnd();
                } else if (!moved && downButton != null
                        && downButton.equals(buttonAt(ev.getX(), ev.getY()))
                        && tool != MotionEvent.TOOL_TYPE_ERASER) {
                    listener.onButtonTap(downButton);
                }
                downButton = null;
                return true;
            case MotionEvent.ACTION_CANCEL:
                main.removeCallbacks(startDrag);
                main.removeCallbacks(holdFired);
                if (dragging) {
                    dragging = false;
                    invalidate();
                    listener.onDragEnd();
                }
                downButton = null;
                return true;
            default:
                return true;
        }
    }
}
