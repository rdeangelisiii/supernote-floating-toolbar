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
import android.view.ViewTreeObserver;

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
        /** The pen is over the drag tab (hovering or on it): block ink everywhere, so a drag can't ink. */
        void onPenOnTab(boolean on);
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
     *   Diamond:      Pen on top. 5th button below the bottom one (it can point up instead:
     *                 tailUp); 6 buttons make a long diamond, rows of 1, 2, 2 and 1.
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
            FAM_L = 5, FAM_J = 6, FAM_TETRIS = 7, FAM_USER = 8;
    static final int SHAPE_COUNT = 36;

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

    // ---------------------------------------------------------------- pull tab
    // A small tab with a four-way arrow on the outline. At the top of the screen (the module
    // decides) it hangs from the bottom of the outline, at the middle of its width (in a top
    // corner: under its lowest button), so a finger on it starts below the strip where Supernote's
    // pull-down menu opens. With "Pull tab" (always) on, elsewhere it sits on the toolbar's long
    // side, centred, on the side facing the middle of the screen; in a bottom corner it sits
    // diagonally in the inner corner. Works in any move mode but Locked.

    static final int TAB_OFF = 0, TAB_TOP = 1, TAB_SIDE = 2, TAB_CORNER = 3;
    private boolean dragTab = false;
    private int tabKind = TAB_OFF;
    private float tabDirX = 0, tabDirY = 1; // SIDE: toward the screen's middle; CORNER: diagonal signs
    private final android.graphics.Matrix tabMatrix = new android.graphics.Matrix();   // tab -> view
    private final android.graphics.Matrix tabInverse = new android.graphics.Matrix();  // view -> tab
    private float tabW = 0, tabH = 0;
    private Path tabPath = new Path();

    // Top bubble ("Space at the top", toolbar at the top): the window reaches the top edge of the
    // screen and a see-through capsule outline sits in the space above the toolbar's top row, so
    // it doesn't seem to float. Looks only: a touch there does nothing (a drag from that close to
    // the edge opens the menu).
    private int topFill = 0;           // the space above the toolbar, px (0: none)
    private final RectF bubbleRect = new RectF();
    private boolean downInFill = false;

    void setTopFill(int px) {
        if (topFill == px) return;
        topFill = px;
        relayout();
        requestLayout();
        invalidate();
    }

    int topFill() {
        return topFill;
    }
    private boolean tabLow = false; // in a top corner: under the lowest button(s), not the middle
    private boolean tabShown = false;
    private final RectF tabRect = new RectF(); // the tab's box; its top part is hidden in the outline
    private boolean downOnTab = false;
    private boolean penDrag = false; // the pen went down on the tab

    /** The drag in progress is the pen's (from the tab): no ink anywhere until it ends. */
    boolean penDragging() {
        return penDrag && dragging;
    }

    /**
     * kind: TAB_OFF, TAB_TOP (corner: in a top corner, under the lowest part), TAB_SIDE (dx, dy:
     * toward the middle of the screen, as fractions of its size) or TAB_CORNER (dx, dy: the signs
     * of the diagonal toward the middle).
     */
    void setTab(int kind, boolean corner, float dx, float dy) {
        if (tabKind == kind && tabLow == corner && tabDirX == dx && tabDirY == dy) return;
        tabKind = kind;
        dragTab = kind != TAB_OFF;
        tabLow = corner;
        tabDirX = dx;
        tabDirY = dy;
        relayout();
        requestLayout();
        invalidate();
    }

    /** The middle of the buttons' box, in view coordinates (to keep the toolbar still when the tab moves). */
    float buttonsCenterX() {
        float a = Float.MAX_VALUE, b = -Float.MAX_VALUE;
        for (PointF p : centers) { a = Math.min(a, p.x); b = Math.max(b, p.x); }
        return centers.length == 0 ? viewW / 2f : (a + b) / 2;
    }

    float buttonsCenterY() {
        float a = Float.MAX_VALUE, b = -Float.MAX_VALUE;
        for (PointF p : centers) { a = Math.min(a, p.y); b = Math.max(b, p.y); }
        return centers.length == 0 ? viewH / 2f : (a + b) / 2;
    }

    /** A point (view coordinates) on the pull tab. */
    private boolean onTab(float x, float y) {
        if (!tabShown) return false;
        float[] q = {x, y};
        tabInverse.mapPoints(q);
        return Math.abs(q[0]) <= tabW / 2 && q[1] >= -hullR && q[1] <= tabH;
    }

    /**
     * How far the outline reaches in direction (ux, uy) along the line through v0 (v0 measured
     * across, along (-uy, ux)): button circles, links and polygon edges.
     */
    private float outlineExtent(PointF[] c, java.util.List<int[]> lk, float ux, float uy, float v0, float fallback) {
        float best = -Float.MAX_VALUE;
        java.util.List<int[]> segs = new java.util.ArrayList<>(lk);
        for (int i = 0; i < polyCount; i++) segs.add(new int[]{i, (i + 1) % polyCount});
        java.util.List<PointF> probe = new java.util.ArrayList<>(java.util.Arrays.asList(c));
        for (int[] e : segs) {
            for (int k = 1; k < 16; k++) {
                float t = k / 16f;
                probe.add(new PointF(c[e[0]].x + (c[e[1]].x - c[e[0]].x) * t, c[e[0]].y + (c[e[1]].y - c[e[0]].y) * t));
            }
        }
        for (PointF p : probe) {
            float a = p.x * ux + p.y * uy, b = -p.x * uy + p.y * ux;
            float db = b - v0;
            if (Math.abs(db) > hullR) continue;
            best = Math.max(best, a + (float) Math.sqrt(hullR * hullR - db * db));
        }
        return best == -Float.MAX_VALUE ? fallback : best;
    }

    void setTailUp(boolean up) {
        if (tailUp == up) return;
        tailUp = up;
        relayout();
        requestLayout();
        invalidate();
    }

    // ---------------------------------------------------------------- custom buttons
    // Up to three buttons the user sets up in Settings. JS sends what each one shows; what a tap
    // does is decided in JS (the tap reports the button's id, "custom1", "custom2" or "custom3").

    private static final class Custom {
        String id, icon, label, eraser, text;
        int penType, penColor;
    }

    private Custom[] customs = new Custom[0];

    /** [{id: custom1|custom2|custom3, icon: pen|eraser|rotate|text, ...}] (custom 1 first) */
    void setCustoms(String json) {
        java.util.List<Custom> list = new java.util.ArrayList<>();
        try {
            org.json.JSONArray a = new org.json.JSONArray(json == null ? "[]" : json);
            for (int i = 0; i < a.length(); i++) {
                org.json.JSONObject o = a.getJSONObject(i);
                Custom c = new Custom();
                c.id = o.optString("id");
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

    // ---------------------------------------------------------------- user design
    // The user's own arrangement for each number of buttons (3 to 7), from Settings > Shapes >
    // User design: one x, y per button in the order Pen, Lasso, Eraser, Settings, custom buttons,
    // in units of the distance between touching buttons. Buttons that touch share one outline;
    // separate ones get their own; all of them move together as one toolbar.

    private final java.util.Map<Integer, float[][]> userDesign = new java.util.HashMap<>();

    /** {"3": [[x, y], ...], ...} */
    void setUserDesign(String json) {
        userDesign.clear();
        try {
            org.json.JSONObject o = new org.json.JSONObject(json == null || json.isEmpty() ? "{}" : json);
            java.util.Iterator<String> keys = o.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                org.json.JSONArray a = o.getJSONArray(k);
                float[][] pos = new float[a.length()][2];
                for (int i = 0; i < a.length(); i++) {
                    org.json.JSONArray p = a.getJSONArray(i);
                    pos[i][0] = (float) p.getDouble(0);
                    pos[i][1] = (float) p.getDouble(1);
                }
                userDesign.put(Integer.parseInt(k), pos);
            }
        } catch (Exception ignored) {
        }
        if (shape / 4 == FAM_USER) {
            relayout();
            requestLayout();
            invalidate();
        }
    }

    private Custom custom(String id) {
        for (Custom c : customs) if (c.id.equals(id)) return c;
        return null;
    }

    /**
     * Toolbar order along a line: Pen, Lasso and Eraser in the centre, Settings next to them, the
     * custom buttons at the far ends: custom 1, Pen, Lasso, Eraser, Settings, custom 2, custom 3.
     * With only one custom button on, it goes at the far end after Settings.
     */
    private String[] buildOrder() {
        java.util.List<String> l = new java.util.ArrayList<>();
        if (customs.length >= 2) l.add(customs[0].id);
        l.add(PEN); l.add(LASSO); l.add(ERASER);
        if (showSettings) l.add(SETTINGS);
        if (customs.length >= 2) for (int i = 1; i < customs.length; i++) l.add(customs[i].id);
        else if (customs.length == 1) l.add(customs[0].id);
        return l.toArray(new String[0]);
    }

    /** Pen, Lasso, Eraser, then Settings and the custom buttons: the order for rows (Block, Tetris). */
    private String[] coreFirst() {
        java.util.List<String> l = new java.util.ArrayList<>(java.util.Arrays.asList(PEN, LASSO, ERASER));
        if (showSettings) l.add(SETTINGS);
        for (Custom c : customs) l.add(c.id);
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

    // The pen over the drag tab: ink is blocked everywhere from the moment it hovers there, so a
    // pen drag from the tab never leaves a line (the block is already on when the pen touches).
    private boolean penOnTab = false;
    private final Runnable tabLeft = () -> setPenOnTab(false);

    private void setPenOnTab(boolean on) {
        if (penOnTab == on) return;
        penOnTab = on;
        listener.onPenOnTab(on);
    }

    @Override
    public boolean onHoverEvent(MotionEvent ev) {
        int tool = ev.getToolType(0);
        if (tool == MotionEvent.TOOL_TYPE_STYLUS) {
            int a = ev.getActionMasked();
            if (a == MotionEvent.ACTION_HOVER_ENTER || a == MotionEvent.ACTION_HOVER_MOVE) {
                boolean on = onTab(ev.getX(), ev.getY()) && buttonAt(ev.getX(), ev.getY()) == null;
                if (on) {
                    main.removeCallbacks(tabLeft);
                    setPenOnTab(true);
                } else if (!penDrag) {
                    main.removeCallbacks(tabLeft);
                    setPenOnTab(false);
                }
            } else if (a == MotionEvent.ACTION_HOVER_EXIT && penOnTab) {
                // A touch-down follows HOVER_EXIT at once: wait before letting go.
                main.removeCallbacks(tabLeft);
                main.postDelayed(tabLeft, 250);
            }
        }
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

    /**
     * A small gap kept between the screen edges and the outline, so the whole outline line shows
     * (also the thicker one while dragging) and none of it goes past an edge.
     */
    int edgeGap() {
        return Math.max(3, Math.round(1.5f * dp));
    }

    /**
     * Clear space to leave above the outline at the top edge: the whole outline line stays on
     * screen, also the thicker one while dragging (rounded down, so none of it goes past the edge).
     */
    int topInset() {
        return Math.max(0, (int) Math.floor(2 * dp - 1.5f * dp));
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
            String[] rows = coreFirst(); // Pen, Lasso / Eraser, Settings / custom buttons
            for (int i = 0; i < n; i++) add(pts, nm, rows[i], (i % 2) * step, (i / 2) * step);
            neighbourLinks(pts, step, lk);
        } else if (fam == FAM_TETRIS) {
            layoutTetris(names, step, pts, nm);
            neighbourLinks(pts, step, lk);
        } else if (fam == FAM_USER) {
            String[] all = coreFirst();
            float[][] pos = userDesign.get(n);
            for (int i = 0; i < n; i++) {
                boolean has = pos != null && i < pos.length;
                add(pts, nm, all[i], (has ? pos[i][0] : i) * step, (has ? pos[i][1] : 0) * step);
            }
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
        float bx0 = minX - hullR, by0 = minY - hullR, bx1 = maxX + hullR, by1 = maxY + hullR;
        tabShown = dragTab && moveMode != MOVE_LOCKED && c.length > 0;
        tabPath = new Path();
        if (tabShown) {
            // Direction the tab points (ux, uy) and where across it sits (v0).
            float ux = 0, uy = 1, v0;
            float cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
            if (tabKind == TAB_CORNER) {
                float k = (float) Math.sqrt(0.5);
                ux = Math.signum(tabDirX) * k;
                uy = Math.signum(tabDirY) * k;
                // The inner corner: across from the button deepest in the corner (the bend).
                PointF deep = c[0];
                for (PointF p : c) if (p.x * ux + p.y * uy < deep.x * ux + deep.y * uy) deep = p;
                v0 = -deep.x * uy + deep.y * ux;
            } else if (tabKind == TAB_SIDE) {
                float w = maxX - minX, h = maxY - minY;
                boolean vertical; // the tab goes above or below
                if (w > h * 1.15f) vertical = true;
                else if (h > w * 1.15f) vertical = false;
                else vertical = Math.abs(tabDirY) >= Math.abs(tabDirX);
                if (vertical) { ux = 0; uy = tabDirY < 0 ? -1 : 1; }
                else { ux = tabDirX < 0 ? -1 : 1; uy = 0; }
                v0 = -cx * uy + cy * ux; // centred along the long side
            } else {
                float tx = cx;
                if (tabLow) {
                    // Centred under the lowest button(s), e.g. the end of the arm down the screen's side.
                    float sum = 0;
                    int k = 0;
                    for (PointF p : c) if (p.y > maxY - dp) { sum += p.x; k++; }
                    if (k > 0) tx = sum / k;
                }
                v0 = -tx; // ux 0, uy 1: across is -x
            }
            float depth = outlineExtent(c, lk, ux, uy, v0, (ux * cx + uy * cy) + hullR);
            tabW = d; // as wide as one button
            tabH = d * 0.5f;
            // Tab coordinates: x across, y outward from the outline (0 at the outline).
            float vx = -uy, vy = ux;
            float baseX = v0 * vx + depth * ux, baseY = v0 * vy + depth * uy;
            tabMatrix.setValues(new float[]{vx, ux, baseX, vy, uy, baseY, 0, 0, 1});
            float r = tabW * 0.3f;
            tabPath.addRoundRect(new RectF(-tabW / 2, -hullR, tabW / 2, tabH), new float[]{0, 0, 0, 0, r, r, r, r}, Path.Direction.CW);
            tabPath.transform(tabMatrix);
            RectF tb = new RectF();
            tabPath.computeBounds(tb, true);
            bx0 = Math.min(bx0, tb.left); by0 = Math.min(by0, tb.top);
            bx1 = Math.max(bx1, tb.right); by1 = Math.max(by1, tb.bottom);
        }
        float ox = -bx0 + margin, oy = -by0 + margin + topFill;
        for (PointF p : c) p.offset(ox, oy);
        tabPath.offset(ox, oy);
        tabMatrix.postTranslate(ox, oy);
        tabMatrix.invert(tabInverse);
        tabPath.computeBounds(tabRect, true);
        if (!tabShown) tabRect.setEmpty();
        centers = c;
        viewW = (int) Math.ceil(bx1 - bx0 + 2 * margin);
        viewH = (int) Math.ceil(by1 - by0 + 2 * margin + topFill);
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
            // One more: right of the right button. Two: custom 2 there and custom 1 left of the Pen.
            // Three: custom 3 right of custom 2.
            if (rest.size() == 1) { add(pts, nm, rest.get(0), v + step, 0); lk.add(new int[]{2, 4}); }
            if (rest.size() >= 2) {
                add(pts, nm, rest.get(1), v + step, 0); lk.add(new int[]{2, 4});
                add(pts, nm, rest.get(0), -v - step, 0); lk.add(new int[]{0, 5});
            }
            if (rest.size() >= 3) { add(pts, nm, rest.get(2), v + 2 * step, 0); lk.add(new int[]{4, 6}); }
            return;
        }
        if (rest.size() >= 2) {
            // 6 buttons: a long diamond. Pen on top, Lasso and Eraser below it, then Settings and
            // custom 1, custom 2 at the bottom; one outline around all of them.
            float y1 = step * RT, y2 = y1 + step, y3 = y2 + step * RT;
            add(pts, nm, PEN, 0, 0); add(pts, nm, ERASER, step / 2, y1); add(pts, nm, rest.get(0), step / 2, y2);
            add(pts, nm, rest.get(1), 0, y3); add(pts, nm, fourth, -step / 2, y2); add(pts, nm, LASSO, -step / 2, y1);
            polyCount = 6;
            if (rest.size() >= 3) {
                // 7 buttons: custom 3 as a tail, below custom 2 (or above the Pen, toward the middle).
                if (tailUp) { add(pts, nm, rest.get(2), 0, -step); lk.add(new int[]{0, 6}); }
                else { add(pts, nm, rest.get(2), 0, y3 + step); lk.add(new int[]{3, 6}); }
            }
            return;
        }
        add(pts, nm, PEN, 0, -v); add(pts, nm, ERASER, h, 0); add(pts, nm, fourth, 0, v); add(pts, nm, LASSO, -h, 0);
        float dir = tailUp ? -1 : 1;
        int a = tailUp ? 0 : 2; // the button the tail hangs from
        if (rest.size() == 1) {
            add(pts, nm, rest.get(0), 0, dir * (v + step));
            lk.add(new int[]{a, 4});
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
     * Tetris (pointing up): a bottom row of up to 4 buttons, Pen, Lasso, Eraser and Settings, and
     * the rest (the custom buttons) in a row centred above it. With 3 buttons the Pen sits on top
     * of Lasso and Eraser. When the two rows differ by an odd number the top buttons sit in the
     * notches between the bottom ones; otherwise directly above them.
     */
    private void layoutTetris(String[] names, float step, java.util.List<PointF> pts, java.util.List<String> nm) {
        int n = names.length;
        int top = Math.max(1, n - 4), bot = n - top;
        java.util.List<String> all = new java.util.ArrayList<>(java.util.Arrays.asList(coreFirst()));
        java.util.List<String> bottom, upper;
        if (n == 3) {
            bottom = java.util.Arrays.asList(LASSO, ERASER);
            upper = java.util.Collections.singletonList(PEN);
        } else {
            bottom = all.subList(0, bot);
            upper = all.subList(bot, n);
        }
        int b = bottom.size(), t = upper.size();
        float dy = (b - t) % 2 != 0 ? -step * RT : -step;
        for (int j = 0; j < b; j++) add(pts, nm, bottom.get(j), (j - (b - 1) / 2f) * step, 0);
        for (int j = 0; j < t; j++) add(pts, nm, upper.get(j), (j - (t - 1) / 2f) * step, dy);
    }

    /**
     * The outline. Compact shapes: their polygon of buttons grown by hullR. Then every link (line
     * shapes, tails) adds a capsule hullR wide, and every button a circle, so the outline follows
     * the buttons tightly: the same gap everywhere, sharp inside bends. With the top fill, a second,
     * wider outline also runs up to the top edge of the screen.
     */
    private void buildOutline() {
        Path u = outlinePath(hullR);
        if (tabShown) {
            u.op(tabPath, Path.Op.UNION);
        }
        hull.set(u);
        bubbleRect.setEmpty();
        if (topFill > 0 && centers.length > 0) {
            // As wide as the top row's outline, from the screen's top edge (the window starts
            // edgeInset above it) down to a small gap above the toolbar.
            float top = Float.MAX_VALUE;
            for (PointF p : centers) top = Math.min(top, p.y);
            float l = Float.MAX_VALUE, r = -Float.MAX_VALUE;
            for (PointF p : centers) {
                if (p.y > top + dp) continue;
                l = Math.min(l, p.x - hullR);
                r = Math.max(r, p.x + hullR);
            }
            float half = 0.75f * dp; // half the line, so the line itself is on screen
            float y0 = edgeInset() + half, y1 = topFill - half;
            if (y1 - y0 > 2 * dp) bubbleRect.set(l + half, y0, r - half, y1);
        }
        updateTouchRegion();
    }

    // ------------------------------------------------------------------ touch region
    // The window is a rectangle, but only the outline (with the tab and the top bubble) catches
    // the pen and fingers: elsewhere they pass through to the page. Uses the hidden
    // ViewTreeObserver insets listener through reflection; if that fails, the whole window catches.

    private final android.graphics.Region touchRegion = new android.graphics.Region();
    private boolean insetsHooked = false;

    private void updateTouchRegion() {
        android.graphics.Region clip = new android.graphics.Region(0, 0, Math.max(1, viewW), Math.max(1, viewH));
        android.graphics.Region r = new android.graphics.Region();
        r.setPath(hull, clip);
        if (!bubbleRect.isEmpty()) {
            android.graphics.Rect b = new android.graphics.Rect();
            bubbleRect.roundOut(b);
            r.op(b, android.graphics.Region.Op.UNION);
        }
        synchronized (touchRegion) {
            touchRegion.set(r);
        }
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        if (insetsHooked) return;
        try {
            Class<?> l = Class.forName("android.view.ViewTreeObserver$OnComputeInternalInsetsListener");
            Class<?> info = Class.forName("android.view.ViewTreeObserver$InternalInsetsInfo");
            final java.lang.reflect.Method setInsets = info.getMethod("setTouchableInsets", int.class);
            final java.lang.reflect.Field regionField = info.getField("touchableRegion");
            final int REGION = info.getField("TOUCHABLE_INSETS_REGION").getInt(null);
            Object proxy = java.lang.reflect.Proxy.newProxyInstance(l.getClassLoader(), new Class<?>[]{l},
                    (obj, m, args) -> {
                        if ("onComputeInternalInsets".equals(m.getName()) && args != null && args.length == 1) {
                            setInsets.invoke(args[0], REGION);
                            android.graphics.Region tr = (android.graphics.Region) regionField.get(args[0]);
                            synchronized (touchRegion) {
                                tr.set(touchRegion);
                            }
                            return null;
                        }
                        if ("equals".equals(m.getName())) return obj == args[0];
                        if ("hashCode".equals(m.getName())) return System.identityHashCode(obj);
                        if ("toString".equals(m.getName())) return "FTTouchRegion";
                        return null;
                    });
            ViewTreeObserver.class.getMethod("addOnComputeInternalInsetsListener", l)
                    .invoke(getViewTreeObserver(), proxy);
            insetsHooked = true;
            touchRegionStatus = "outline only";
        } catch (Throwable t) {
            touchRegionStatus = "whole window (" + t.getClass().getSimpleName() + ")";
            android.util.Log.w("FloatingToolbar", "touch region: " + t);
        }
    }

    @Override
    protected void onDetachedFromWindow() {
        super.onDetachedFromWindow();
        insetsHooked = false; // a new window gets a new ViewTreeObserver
        main.removeCallbacks(tabLeft);
        setPenOnTab(false);
    }

    /** "outline only" when the touch region works, else why not (for Diagnostics). */
    static volatile String touchRegionStatus = "not set yet";

    /**
     * Where NOTE must not ink while the pen is over the toolbar, in view coordinates: a square
     * around each button's circle of outline, the drag tab and the top bubble.
     */
    java.util.List<android.graphics.Rect> noInkRects() {
        java.util.List<android.graphics.Rect> out = new java.util.ArrayList<>();
        for (PointF p : centers) {
            out.add(new android.graphics.Rect(Math.round(p.x - hullR), Math.round(p.y - hullR),
                    Math.round(p.x + hullR), Math.round(p.y + hullR)));
        }
        if (tabShown) {
            android.graphics.Rect t = new android.graphics.Rect();
            tabRect.roundOut(t);
            out.add(t);
        }
        if (!bubbleRect.isEmpty()) {
            android.graphics.Rect b = new android.graphics.Rect();
            bubbleRect.roundOut(b);
            out.add(b);
        }
        return out;
    }

    /** The buttons' outline at radius rad (see buildOutline). */
    private Path outlinePath(float rad) {
        Path u = new Path();
        if (polyCount > 0) u.set(hullPath(polyCount, rad));
        for (int i = polyCount; i < centers.length; i++) {
            Path circle = new Path();
            circle.addCircle(centers[i].x, centers[i].y, rad, Path.Direction.CW);
            u.op(circle, Path.Op.UNION);
        }
        if (polyCount == 0) {
            for (PointF p : centers) {
                Path circle = new Path();
                circle.addCircle(p.x, p.y, rad, Path.Direction.CW);
                u.op(circle, Path.Op.UNION);
            }
        }
        for (int[] e : links) {
            PointF p = centers[e[0]], q = centers[e[1]];
            float ex = q.x - p.x, ey = q.y - p.y, len = (float) Math.hypot(ex, ey);
            if (len <= 0) continue;
            float nx = -ey / len * rad, ny = ex / len * rad;
            Path band = new Path();
            band.moveTo(p.x + nx, p.y + ny);
            band.lineTo(q.x + nx, q.y + ny);
            band.lineTo(q.x - nx, q.y - ny);
            band.lineTo(p.x - nx, p.y - ny);
            band.close();
            u.op(band, Path.Op.UNION);
        }
        return u;
    }

    /** Outline hugging the first n buttons: their polygon grown by rad (lines plus corner arcs). */
    private Path hullPath(int n, float rad) {
        Path h = new Path();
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
            RectF oval = new RectF(p.x - rad, p.y - rad, p.x + rad, p.y + rad);
            h.arcTo(oval, start, sweep, i == 0);
        }
        h.close();
        return h;
    }

    @Override
    protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        setMeasuredDimension(viewW, viewH);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        if (!bubbleRect.isEmpty()) {
            // See-through: the line only, so the page shows inside.
            stroke.setStrokeWidth(1.5f * dp);
            float rr = bubbleRect.height() / 2;
            canvas.drawRoundRect(bubbleRect, rr, rr, stroke);
        }
        canvas.drawPath(hull, white);
        float outline = dragging ? 3f * dp : 1.5f * dp;
        stroke.setStrokeWidth(outline);
        canvas.drawPath(hull, stroke);
        stroke.setStrokeWidth(1.2f * dp);
        if (tabShown) {
            float[] m = {0, tabH / 2};
            tabMatrix.mapPoints(m);
            drawMoveArrows(canvas, m[0], m[1]);
        }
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

    /** The drag tab's icon: a cross of four arrows. */
    private void drawMoveArrows(Canvas canvas, float cx, float cy) {
        float a = d * 0.17f, hd = d * 0.07f;
        stroke.setStrokeWidth(1.6f * dp);
        canvas.drawLine(cx - a, cy, cx + a, cy, stroke);
        canvas.drawLine(cx, cy - a, cx, cy + a, stroke);
        int[][] dirs = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};
        for (int[] e : dirs) {
            float px = cx + e[0] * (a + hd * 0.6f), py = cy + e[1] * (a + hd * 0.6f);
            Path head = new Path();
            head.moveTo(px + e[0] * hd * 0.4f, py + e[1] * hd * 0.4f);
            head.lineTo(px - e[0] * hd - e[1] * hd, py - e[1] * hd + e[0] * hd);
            head.lineTo(px - e[0] * hd + e[1] * hd, py - e[1] * hd - e[0] * hd);
            head.close();
            canvas.drawPath(head, fill);
        }
        stroke.setStrokeWidth(1.2f * dp);
    }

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
        } else if ("back".equals(c.icon)) {
            // Back: a U-turn arrow (right, curving back to the left).
            float w = s * 0.34f, r = s * 0.20f, top = cy - s * 0.12f;
            stroke.setStrokeWidth(1.8f * dp);
            Path u = new Path();
            u.moveTo(cx - w, top);
            u.lineTo(cx + w - r, top);
            u.arcTo(new RectF(cx + w - 2 * r, top, cx + w, top + 2 * r), -90, 180, false);
            u.lineTo(cx - w * 0.3f, top + 2 * r);
            canvas.drawPath(u, stroke);
            float l = s * 0.20f;
            Path head = new Path();
            head.moveTo(cx - w - l * 0.2f, top);
            head.lineTo(cx - w + l, top - l * 0.75f);
            head.lineTo(cx - w + l, top + l * 0.75f);
            head.close();
            canvas.drawPath(head, fill);
            stroke.setStrokeWidth(1.2f * dp);
        } else if ("magnify".equals(c.icon)) {
            // MagWrite: a magnifying glass.
            float r = s * 0.24f, gx = cx - s * 0.08f, gy = cy - s * 0.08f;
            stroke.setStrokeWidth(1.8f * dp);
            canvas.drawCircle(gx, gy, r, stroke);
            float h = (float) (r / Math.sqrt(2));
            stroke.setStrokeWidth(3f * dp);
            canvas.drawLine(gx + h, gy + h, gx + h + s * 0.22f, gy + h + s * 0.22f, stroke);
            stroke.setStrokeWidth(1.2f * dp);
        } else if ("insert".equals(c.icon)) {
            // Insert page: a page with a folded corner and a plus.
            float w = s * 0.28f, h = s * 0.38f, f = s * 0.12f;
            stroke.setStrokeWidth(1.5f * dp);
            Path pg = new Path();
            pg.moveTo(cx - w, cy - h);
            pg.lineTo(cx + w - f, cy - h);
            pg.lineTo(cx + w, cy - h + f);
            pg.lineTo(cx + w, cy + h);
            pg.lineTo(cx - w, cy + h);
            pg.close();
            canvas.drawPath(pg, stroke);
            float p = s * 0.15f, py = cy + s * 0.04f;
            stroke.setStrokeWidth(1.8f * dp);
            canvas.drawLine(cx - p, py, cx + p, py, stroke);
            canvas.drawLine(cx, py - p, cx, py + p, stroke);
            stroke.setStrokeWidth(1.2f * dp);
        } else if ("tray".equals(c.icon)) {
            // Insert: an arrow down into a tray.
            stroke.setStrokeWidth(1.8f * dp);
            float tw = s * 0.36f, ty = cy + s * 0.12f, td = s * 0.2f;
            Path tray = new Path();
            tray.moveTo(cx - tw, ty);
            tray.lineTo(cx - tw, ty + td);
            tray.lineTo(cx + tw, ty + td);
            tray.lineTo(cx + tw, ty);
            canvas.drawPath(tray, stroke);
            float top = cy - s * 0.4f, tip = cy + s * 0.18f, hw = s * 0.14f;
            canvas.drawLine(cx, top, cx, tip, stroke);
            canvas.drawLine(cx - hw, tip - hw, cx, tip, stroke);
            canvas.drawLine(cx + hw, tip - hw, cx, tip, stroke);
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
        int tool = ev.getToolType(0);
        boolean finger = tool == MotionEvent.TOOL_TYPE_FINGER;
        pen.onTouch(ev);
        float slop = (finger ? 12 : 6) * dp;
        switch (ev.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                penDrag = false;
                if (tool == MotionEvent.TOOL_TYPE_STYLUS && tabShown && buttonAt(ev.getX(), ev.getY()) == null
                        && onTab(ev.getX(), ev.getY())) {
                    // The pen on the drag tab: it can drag the toolbar from here (and only here).
                    penDrag = true;
                    main.removeCallbacks(tabLeft);
                    setPenOnTab(true);
                    downButton = null;
                    downOnTab = true;
                    downInFill = false;
                    downRawX = ev.getRawX();
                    downRawY = ev.getRawY();
                    downWinX = windowX;
                    downWinY = windowY;
                    dragging = false;
                    moved = false;
                    return true;
                }
                if (tool == MotionEvent.TOOL_TYPE_STYLUS) {
                    // Elsewhere the pen never drags, so act the moment it touches: a quick, light tap that
                    // lifts at once (or skids) still counts. Only a touch inside a button's circle
                    // does anything (the outline and the space inside a corner bend don't).
                    downButton = null;
                    moved = true; // its lift must not tap again
                    String b = buttonAt(ev.getX(), ev.getY());
                    if (b != null) listener.onButtonTap(b);
                    return true;
                }
                downButton = buttonAt(ev.getX(), ev.getY());
                // Below the outline: only the tab's visible part counts as the tab.
                downOnTab = downButton == null && onTab(ev.getX(), ev.getY());
                // The top fill is for looks: a touch there neither drags nor taps.
                downInFill = topFill > 0 && downButton == null && ev.getY() < topFill;
                downRawX = ev.getRawX();
                downRawY = ev.getRawY();
                downWinX = windowX;
                downWinY = windowY;
                dragging = false;
                moved = false;
                // Only a finger moves the toolbar, never the pen. In long-press mode a ½ s hold
                // starts the drag; in drag mode moving the finger past the slop does.
                if (finger && !downInFill && moveMode == MOVE_LONG_PRESS) main.postDelayed(startDrag, LONG_PRESS_MS);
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
                    if ((finger && !downInFill && (moveMode == MOVE_DRAG || downOnTab)) || penDrag) {
                        beginDrag();
                        listener.onDragMove(downWinX + Math.round(dx), downWinY + Math.round(dy));
                    }
                }
                return true;
            }
            case MotionEvent.ACTION_UP:
                main.removeCallbacks(startDrag);
                if (penDrag) {
                    penDrag = false;
                    // Stay blocked a moment: the pen usually hovers on over the tab after lifting.
                    main.removeCallbacks(tabLeft);
                    main.postDelayed(tabLeft, 500);
                }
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
                if (penDrag) {
                    penDrag = false;
                    // Stay blocked a moment: the pen usually hovers on over the tab after lifting.
                    main.removeCallbacks(tabLeft);
                    main.postDelayed(tabLeft, 500);
                }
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
