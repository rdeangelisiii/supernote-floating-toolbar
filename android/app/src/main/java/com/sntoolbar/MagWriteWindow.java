package com.sntoolbar;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Region;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;

import java.util.ArrayList;
import java.util.List;

/**
 * MagWrite: a frame on the page shows where the writing goes; you write in a big box
 * elsewhere, which shows the page under the frame, magnified, and each stroke lands in the frame,
 * shrunk by the zoom.
 *
 * When the pen lifts, the stroke is handed to JS, which adds it to the page.
 * The frame only hovers over the page: drag it with a finger or the pen (no ink is drawn under it),
 * and the box follows what's in it as it moves. The box sits at the bottom of the screen, or at the
 * top while the frame is in the bottom quarter. The page picture is a whole page made in JS (setPage);
 * strokes written since are drawn over it.
 *
 * Bar (top of the box; the pen, or a finger too if that option is on): move, line up, left, right, new line, pen/eraser, zoom −, zoom,
 * zoom +, ✕.
 */
@SuppressLint("ViewConstructor")
final class MagWriteWindow extends View {

    interface Listener {
        /** A finished stroke: x, y, pressure triples in screen pixels, and its thickness on the page (1: the pen's own). */
        void onStroke(float[] xyp, float thin);
        /** The Eraser was chosen on the bar. */
        void onEraser();
        /** The eraser is rubbing: its latest path (x, y pairs in screen pixels), a few times a second. */
        void onRub(float[] xy, int mode);
        /** An eraser stroke in the box: x, y pairs in screen pixels (the page under the frame). */
        void onErase(float[] xy, int mode);
        /** The stylus button was pressed twice: NOTE's lasso, which only works on the page. */
        void onLasso();
        void onCloseTapped();
        void onPrefs(float zoom, boolean realPen, int height);
        /** The box's rectangle (no ink there). */
        void onRect(Rect box);
        /** The pen is over the frame or the box's move button (hovering or touching): no ink anywhere. */
        void onFramePen(boolean on);
        /** The frame was put somewhere else: the page picture may be out of date. */
        void onPlaced();
        /** The pen is over the box (hovering or writing), or has left it. */
        void onPenNear(boolean near);
    }

    private final Listener listener;
    private final WindowManager wm;
    private final WindowManager.LayoutParams lp, frameLp;
    private final FrameView frame;
    private final float dp;
    private final int screenW, screenH;
    private boolean attached = false;

    private int boxW, boxH, barH;
    private float zoom = 2f;
    private boolean eraser = false;
    /** Supernote's erasers (as in src/magwrite.ts): a spot, whole strokes, or what's circled. */
    static final int SPOT = 0, STROKE = 1, REGION = 2;
    private int mainEraser = STROKE, buttonEraser = REGION, endEraser = STROKE;
    // The frame on the page (screen pixels).
    private float fx, fy;
    private int lineLeft; // where a new line starts: the left edge where the frame was last dropped
    private boolean frameLow = false; // the frame is in the bottom quarter: the box is at the top
    private boolean dragged = false; // the box was dragged somewhere: it stays there unless the frame is under it

    /** Something drawn over the page picture, in screen pixels: a written stroke, or an erased one (painted white). */
    private static final class Mark {
        final float[] pts;
        final float width; // on the page, in screen pixels
        final int argb;
        final boolean marker;
        final RectF box = new RectF(); // what it covers, with its width
        final int no; // written: its number since the box opened; erased: the last number before it
        Mark(float[] pts, float width, int argb, boolean marker, int no) {
            this.pts = pts;
            this.width = width;
            this.argb = argb;
            this.marker = marker;
            this.no = no;
            if (pts.length > 1) {
                box.set(pts[0], pts[1], pts[0], pts[1]);
                for (int i = 2; i + 1 < pts.length; i += 2) box.union(pts[i], pts[i + 1]);
                box.inset(-width - 4, -width - 4);
            }
        }
    }

    private final List<Mark> marks = new ArrayList<>();
    private int strokeNo = 0;
    private Bitmap page; // the whole page's picture (null: not loaded yet)
    private String message;
    private int pageJob = 0; // the newest picture asked for (older ones still loading are dropped)
    /**
     * The box's contents (page and marks), drawn once. The stroke being written is drawn over it and
     * only goes in when the pen lifts, so this big picture stays the same while writing.
     */
    private Bitmap cache;
    private boolean cacheDirty = true;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final List<Float> cur = new ArrayList<>();
    private final List<Float> curP = new ArrayList<>();
    private final Path live = new Path(); // the stroke being written, in view pixels
    private boolean drawing = false;
    private Runnable pageReady; // a page picture that arrived during a stroke: shown when the pen lifts

    private final Paint white = new Paint(), line = new Paint(Paint.ANTI_ALIAS_FLAG), bar = new Paint(Paint.ANTI_ALIAS_FLAG), ink = new Paint(Paint.ANTI_ALIAS_FLAG),
            rub = new Paint(Paint.ANTI_ALIAS_FLAG), text = new Paint(Paint.ANTI_ALIAS_FLAG), bmp = new Paint(Paint.FILTER_BITMAP_FLAG);
    private float penPx = 0, penMm = 0;
    private boolean realPen = false; // lines are the pen's real size in the box, so thinner on the page
    private int penArgb = 0xFF000000;
    private boolean penMarker = false;

    MagWriteWindow(Context ctx, Listener listener) {
        super(ctx);
        this.listener = listener;
        wm = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
        DisplayMetrics m = new DisplayMetrics();
        wm.getDefaultDisplay().getRealMetrics(m);
        screenW = m.widthPixels;
        screenH = m.heightPixels;
        dp = ctx.getResources().getDisplayMetrics().density;
        white.setColor(0xFFFFFFFF);
        line.setColor(0xFF000000);
        line.setStyle(Paint.Style.STROKE);
        line.setStrokeWidth(1.5f * dp);
        bar.setColor(0xFF000000);
        bar.setStyle(Paint.Style.STROKE);
        bar.setStrokeCap(Paint.Cap.ROUND);
        ink.setColor(0xFF000000);
        ink.setStyle(Paint.Style.STROKE);
        ink.setStrokeCap(Paint.Cap.ROUND);
        ink.setStrokeJoin(Paint.Join.ROUND);
        rub.setColor(0xFFAAAAAA);
        rub.setStyle(Paint.Style.STROKE);
        rub.setStrokeCap(Paint.Cap.ROUND);
        rub.setStrokeJoin(Paint.Join.ROUND);
        text.setColor(0xFF000000);
        text.setTextAlign(Paint.Align.CENTER);
        text.setTextSize(17 * dp);
        int type = Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
        lp = new WindowManager.LayoutParams(1, 1, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        // The frame: a window of its own over the page; touches on it drag it and never reach the note.
        frameLp = new WindowManager.LayoutParams(1, 1, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        frameLp.gravity = Gravity.TOP | Gravity.START;
        frame = new FrameView(ctx);
    }

    boolean isOpen() {
        return attached;
    }

    private int height = 1; // the box's: 0 small, 1 medium, 2 large

    private int heightFor(int height) {
        float[] hf = {0.16f, 0.22f, 0.3f};
        return Math.round(screenH * hf[Math.max(0, Math.min(2, height))]) + barH;
    }

    /** The height or zoom was changed (in Settings, or the height on the bar) while the boxes are open: use it at once. */
    void configure(int height, float zoom) {
        if (!attached) return;
        this.height = Math.max(0, Math.min(2, height));
        boxH = heightFor(height);
        if (zoom >= 1.5f) this.zoom = zoom;
        lp.height = boxH;
        if (dragged) lp.y = Math.max(0, Math.min(screenH - boxH, lp.y));
        else lp.y = frameLow ? Math.round(24 * dp) : bottomY();
        try {
            wm.updateViewLayout(this, lp);
        } catch (Exception ignored) {
        }
        placeFrame(); // its size follows, and the box moves out of its way if needed
        listener.onRect(rect());
    }

    /** Show both boxes. height: 0 small, 1 medium, 2 large (the writing box). x, y: the frame's center (-1: its usual place). */
    void open(int height, float zoom, float x, float y, boolean realPen) {
        this.realPen = realPen;
        zoomList = false;
        this.height = Math.max(0, Math.min(2, height));
        barH = Math.round(46 * dp);
        boxW = Math.round(screenW * 0.94f);
        boxH = heightFor(height);
        this.zoom = zoom >= 1.5f ? zoom : 2f;
        lp.width = boxW;
        lp.height = boxH;
        lp.x = (screenW - boxW) / 2;
        lp.y = bottomY();
        dragged = false;
        frameLow = false;
        lineLeft = Math.round(screenW * 0.06f);
        fx = lineLeft;
        fy = Math.round(screenH * 0.12f);
        if (x >= 0 && y >= 0) {
            fx = Math.max(0, Math.min(screenW - frameW(), x - frameW() / 2));
            fy = y - frameH() / 2; // placeFrame keeps it on the page
            lineLeft = Math.round(fx);
        }
        frameDrag = false;
        marks.clear();
        strokeNo = 0;
        message = null;
        showOrHide();
        if (!attached) {
            wm.addView(frame, frameLp);
            wm.addView(this, lp);
            attached = true;
        } else {
            wm.updateViewLayout(this, lp);
        }
        placeFrame();
        listener.onRect(rect());
        invalidate();
    }

    private boolean hidden = false;

    /** Out of sight and out of reach (Settings covers the note), but still open: everything stays as it is. */
    void setHidden(boolean on) {
        if (on == hidden) return;
        hidden = on;
        zoomList = false;
        if (on) setPenNear(false);
        showOrHide();
    }

    private void showOrHide() {
        setVisibility(hidden ? GONE : VISIBLE);
        frame.setVisibility(hidden ? GONE : VISIBLE);
        invalidate();
    }

    void close() {
        if (!attached) return;
        try {
            wm.removeView(this);
        } catch (Exception ignored) {
        }
        try {
            wm.removeView(frame);
        } catch (Exception ignored) {
        }
        main.removeCallbacks(dragStep);
        setPenOnFrame(false);
        frameDrag = false;
        attached = false;
        drawing = false;
        pageReady = null;
        live.rewind();
        marks.clear();
        cur.clear();
        curP.clear();
        pageJob++;
        if (page != null) page.recycle();
        page = null;
        if (cache != null) cache.recycle();
        cache = null;
        setPenNear(false);
        EinkFast.set(getContext(), false);
    }

    void setPen(float mm, int argb, boolean marker) {
        DisplayMetrics m = getResources().getDisplayMetrics();
        penMm = mm;
        penPx = mm > 0 ? mm / 25.4f * m.xdpi : 0;
        penArgb = argb;
        penMarker = marker;
    }

    private static final float THINNEST = 0.1f; // mm on the page

    /**
     * How thick a line comes out on the page, as a part of the pen's own size. The box magnifies the
     * page, so with the pen's real size in the box it's 1/zoom there, but never thinner than THINNEST.
     */
    private float thin() {
        if (!realPen) return 1;
        return Math.min(1, Math.max(1 / zoom, penMm > 0 ? THINNEST / penMm : 0));
    }

    // ------------------------------------------------------------------ the page picture

    /**
     * A new picture of the whole page (PNG), read off the main thread. Strokes numbered up to upTo
     * are in it, so they aren't drawn over it any more.
     */
    void setPage(String png, int upTo) {
        final int job = ++pageJob;
        new Thread(() -> {
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inPreferredConfig = Bitmap.Config.RGB_565;
            Bitmap b = null;
            try {
                b = BitmapFactory.decodeFile(png, o);
            } catch (Throwable ignored) {
            }
            final Bitmap got = b;
            final Runnable show = () -> {
                if (!attached || job != pageJob) {
                    if (got != null) got.recycle();
                    return;
                }
                if (got == null) {
                    if (page == null) setMessage("Couldn't load this page");
                    return;
                }
                if (page != null) page.recycle();
                page = got;
                message = null;
                for (int i = marks.size() - 1; i >= 0; i--) if (marks.get(i).no <= upTo) marks.remove(i);
                redraw();
            };
            main.post(() -> {
                if (drawing) {
                    pageReady = show; // not in the middle of a stroke
                } else {
                    show.run();
                }
            });
        }, "mag-page").start();
    }

    /** Another page shows now: forget the old one's picture and the strokes numbered up to upTo. */
    void newPage(int upTo) {
        pageJob++;
        if (page != null) page.recycle();
        page = null;
        message = null;
        for (int i = marks.size() - 1; i >= 0; i--) if (marks.get(i).no <= upTo) marks.remove(i);
        redraw();
    }

    void setMessage(String m) {
        message = m;
        redraw();
    }

    /** Strokes erased on the page: {width, x, y, x, y, …} in screen pixels, painted out at once. */
    void erased(List<float[]> list) {
        for (float[] f : list) {
            if (f.length < 3) continue;
            Mark m = new Mark(java.util.Arrays.copyOfRange(f, 1, f.length), f[0], 0xFFFFFFFF, false, strokeNo);
            marks.add(m);
            bake(m);
        }
        invalidate();
    }

    /** Redraw the box's contents as well (invalidate() alone keeps them). */
    private void redraw() {
        cacheDirty = true;
        invalidate();
    }

    Rect rect() {
        return new Rect(lp.x, lp.y, lp.x + boxW, lp.y + boxH);
    }

    // ------------------------------------------------------------------ places

    private int bottomY() { return screenH - boxH - Math.round(24 * dp); }

    // Dragging the frame. Moves are drawn at most every 40 ms (the e-ink screen can't keep up with more).
    private boolean frameDrag = false, framePen = false, stepQueued = false;
    private float dragRawX, dragRawY, dragFx, dragFy;
    private final Runnable dragStep = () -> {
        stepQueued = false;
        if (attached) placeFrame();
    };

    // The pen over something it can drag (the frame, or the box's move button): ink is blocked on the
    // whole page from the moment it hovers there. Blocking it only when the pen touches is too late:
    // the stroke has already begun by then (the toolbar's pull tab works the same way). While the pen
    // isn't there nothing is blocked at the frame, so a line begun beside it keeps going behind it.
    private boolean penOnFrame = false;
    private final Runnable frameLeft = () -> setPenOnFrame(false);

    private void setPenOnFrame(boolean on) {
        main.removeCallbacks(frameLeft);
        if (penOnFrame == on) return;
        penOnFrame = on;
        listener.onFramePen(on);
    }

    private boolean onFrameHover(MotionEvent ev) {
        if (ev.getActionMasked() == MotionEvent.ACTION_HOVER_EXIT) {
            main.removeCallbacks(frameLeft);
            main.postDelayed(frameLeft, 150); // the pen may just be touching down; if it left, it can write again at once
        } else {
            setPenOnFrame(true);
        }
        return true;
    }

    private boolean onFrameTouch(MotionEvent ev) {
        int a = ev.getActionMasked();
        if (a == MotionEvent.ACTION_DOWN) {
            int tool = ev.getToolType(0);
            boolean pen = tool == MotionEvent.TOOL_TYPE_STYLUS || tool == MotionEvent.TOOL_TYPE_ERASER;
            // A hand resting on the frame while the pen is at the box doesn't move it.
            frameDrag = pen || !penNear;
            if (!frameDrag) return true;
            framePen = pen;
            if (pen) setPenOnFrame(true);
            dragRawX = ev.getRawX();
            dragRawY = ev.getRawY();
            dragFx = fx;
            dragFy = fy;
            EinkFast.set(getContext(), true);
        } else if (a == MotionEvent.ACTION_POINTER_DOWN && frameDrag && !framePen) {
            // More fingers: a spread or pinch, not a drag. Put the frame back where it was.
            main.removeCallbacks(dragStep);
            stepQueued = false;
            frameDrag = false;
            EinkFast.set(getContext(), penNear);
            fx = dragFx;
            fy = dragFy;
            placeFrame();
        } else if (a == MotionEvent.ACTION_MOVE && frameDrag) {
            fx = dragFx + ev.getRawX() - dragRawX;
            fy = dragFy + ev.getRawY() - dragRawY;
            if (!stepQueued) {
                stepQueued = true;
                main.postDelayed(dragStep, 40);
            }
        } else if ((a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) && frameDrag) {
            main.removeCallbacks(dragStep);
            stepQueued = false;
            frameDrag = false;
            EinkFast.set(getContext(), penNear);
            boolean moved = Math.hypot(fx - dragFx, fy - dragFy) > 2 * dp;
            placeFrame();
            if (framePen) main.postDelayed(frameLeft, 1500); // if no hover follows, the pen has left
            if (moved) {
                lineLeft = Math.round(fx);
                listener.onPlaced();
            }
        }
        return true;
    }

    /** The frame with its border, on the screen (its window has room for the tab above and below that). */
    private Rect frameRect() {
        int room = tabRoom();
        return new Rect(frameLp.x, frameLp.y + room, frameLp.x + frameLp.width, frameLp.y + frameLp.height - room);
    }

    /** The tab, on the screen: in the middle of the frame's top or bottom edge, reaching into its border. */
    private Rect tabRect(boolean below) {
        Rect f = frameRect();
        int w = Math.round(TAB_W * dp), h = Math.round(TAB_H * dp), over = Math.round(TAB_OVER * dp);
        int x = f.centerX() - w / 2, y = below ? f.bottom - over : f.top + over - h;
        return new Rect(x, y, x + w, y + h);
    }

    private int tabRoom() { return Math.round((TAB_H - TAB_OVER) * dp); }

    /**
     * The box is at the top of the screen while the frame reaches below three quarters of the
     * screen, else at the bottom (it switches as the frame is dragged across). If the box is so tall
     * that its place at the bottom starts higher than that, the line is its top edge, so it never
     * covers the frame or its tab. A box moved by hand stays put until the frame crosses the line or is under it.
     */
    private void placeBox() {
        int edge = Math.round(FRAME_BORDER * dp) + tabRoom(); // the border and the tab, outside the frame's area
        float line = Math.min(screenH * 0.75f, bottomY() - edge), bottom = fy + frameH();
        // Going back up it must clear the line by a little, so the box doesn't flicker between the two.
        boolean low = frameLow ? bottom > line - 12 * dp : bottom > line;
        boolean crossed = low != frameLow;
        frameLow = low;
        Rect f = new Rect(Math.round(fx), Math.round(fy) - (low ? edge : 0), Math.round(fx + frameW()), Math.round(bottom) + (low ? 0 : edge));
        if (dragged && !crossed && !Rect.intersects(f, rect())) return;
        dragged = false;
        int x = (screenW - boxW) / 2, y = low ? Math.round(24 * dp) : bottomY();
        if (x == lp.x && y == lp.y) return;
        lp.x = x;
        lp.y = y;
        if (!attached) return;
        try {
            wm.updateViewLayout(this, lp);
        } catch (Exception ignored) {
        }
        listener.onRect(rect());
    }

    // ------------------------------------------------------------------ geometry

    private float frameW() { return boxW / zoom; }
    private float frameH() { return (boxH - barH) / zoom; }

    /** Box point (view) -> screen point under the frame. */
    private float sx(float vx) { return fx + vx / zoom; }
    private float sy(float vy) { return fy + (vy - barH) / zoom; }
    private float vx(float sx) { return (sx - fx) * zoom; }
    private float vy(float sy) { return (sy - fy) * zoom + barH; }

    private static final float FRAME_BORDER = 8; // dp
    private static final float TAB_W = 60, TAB_H = 24, TAB_OVER = 5; // dp; how far it reaches into the border

    private boolean tabBelow = true; // the tab is on the frame's bottom edge, else on its top one
    private final Region catches = new Region(); // the part of the frame's window that catches the pen and fingers

    /**
     * The tab is on the frame's bottom edge, and on its top one while the frame is low and the box is at
     * the top of the screen (they trade places together: placeBox). It's drawn in the frame's own window,
     * so the two always move as one.
     */
    private void placeTab() {
        tabBelow = !frameLow;
        Rect f = frameRect(), t = tabRect(tabBelow);
        f.offset(-frameLp.x, -frameLp.y);
        t.offset(-frameLp.x, -frameLp.y);
        synchronized (catches) {
            catches.set(f);
            catches.op(t, Region.Op.UNION);
        }
        frame.requestLayout();
        frame.invalidate();
    }

    /** Put the frame at fx, fy (kept on the page), and show what's in it. */
    private void placeFrame() {
        fx = Math.max(0, Math.min(screenW - frameW(), fx));
        fy = Math.max(0, Math.min(screenH - frameH(), fy));
        int pad = Math.round(FRAME_BORDER * dp); // the border is outside the area it frames
        frameLp.x = Math.round(fx) - pad;
        frameLp.y = Math.round(fy) - pad - tabRoom();
        frameLp.width = Math.round(frameW()) + 2 * pad;
        frameLp.height = Math.round(frameH()) + 2 * (pad + tabRoom());
        if (attached) {
            try {
                wm.updateViewLayout(frame, frameLp);
            } catch (Exception ignored) {
            }
        }
        frame.invalidate();
        placeBox();
        placeTab();
        redraw();
    }

    // Bar buttons, left to right.
    private static final int B_MOVE = 0, B_UP = 1, B_LEFT = 2, B_RIGHT = 3, B_NEWLINE = 4, B_TOOL = 5, B_SIZE = 6, B_MINUS = 7, B_ZOOM = 8, B_PLUS = 9,
            B_HEIGHT = 10, B_CLOSE = 11, B_COUNT = 12;
    /** Each starts a new section of the bar: a line is drawn before it. */
    private static final int[] SECTIONS = {B_UP, B_TOOL, B_MINUS, B_HEIGHT, B_CLOSE};

    // The list of zooms, opened by the zoom's own button: every one − and + can reach, down two columns.
    private static final float ZOOM_MIN = 1.5f, ZOOM_MAX = 6f, ZOOM_STEP = 0.5f;
    private static final int ZOOMS = 10, ZOOM_ROWS = 5, B_ZOOM_ITEM = 100; // B_ZOOM_ITEM + n: the list's item n
    private static final float ITEM_W = 60, ITEM_H = 38; // dp; five rows fit in the smallest box
    private boolean zoomList = false;

    private RectF zoomItem(int n) {
        RectF b = button(B_ZOOM);
        float w = ITEM_W * dp, h = ITEM_H * dp, l = b.centerX() - w + n / ZOOM_ROWS * w, t = barH + n % ZOOM_ROWS * h;
        return new RectF(l, t, l + w, t + h);
    }

    private RectF button(int b) {
        float w = boxW / (float) B_COUNT;
        return new RectF(b * w, 0, (b + 1) * w, barH);
    }

    private int buttonAt(float x, float y) {
        if (y > barH) {
            if (zoomList) for (int n = 0; n < ZOOMS; n++) if (zoomItem(n).contains(x, y)) return B_ZOOM_ITEM + n;
            return -1;
        }
        int b = (int) (x / (boxW / (float) B_COUNT));
        return b >= 0 && b < B_COUNT ? b : -1;
    }

    // ------------------------------------------------------------------ drawing

    /** Ink of a width on the page (screen px), magnified. */
    private void inkFor(float px, int argb, boolean marker) {
        ink.setColor(marker ? (argb & 0x00FFFFFF) | 0x88000000 : argb);
        ink.setStrokeCap(marker ? Paint.Cap.BUTT : Paint.Cap.ROUND);
        ink.setStrokeWidth(px > 0 ? Math.max(1f, px * zoom) : 2 * dp);
    }

    /** Draw the magnified page and everything written since into the cache (its top is the bar's lower edge). */
    private void drawCache() {
        int w = boxW, h = boxH - barH;
        if (w <= 0 || h <= 0) return;
        if (cache == null || cache.getWidth() != w || cache.getHeight() != h) {
            if (cache != null) cache.recycle();
            cache = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        }
        Canvas c = new Canvas(cache);
        c.drawRect(0, 0, w, h, white);
        if (page != null) {
            c.save();
            c.scale(zoom, zoom);
            c.translate(-fx, -fy);
            float s = screenW / (float) page.getWidth(); // picture pixels -> screen pixels
            c.scale(s, s);
            c.drawBitmap(page, 0, 0, bmp);
            c.restore();
        } else {
            c.drawText(message != null ? message : "Loading the page\u2026", w / 2f, h / 2f, text);
        }
        c.translate(0, -barH);
        RectF seen = new RectF(fx, fy, fx + frameW(), fy + frameH());
        for (Mark m : marks) {
            if (!RectF.intersects(seen, m.box)) continue; // outside the frame
            inkFor(m.width, m.argb, m.marker);
            drawPoly(c, m.pts, ink, true);
        }
        cacheDirty = false;
    }

    /** Which eraser the bar's Eraser, the stylus button and the pen's eraser end are: the same as on the page. */
    void setErasers(int main, int button, int end) {
        mainEraser = main;
        buttonEraser = button;
        endEraser = end;
    }

    /** How far the eraser reaches (as in src/magwrite.ts), in the box. */
    private float rubRadius() { return screenW / 1404f * 11.8f * zoom * (eraseMode == SPOT ? 0.8f : 1f); }

    // While rubbing, the path since the last report goes out every 40 ms, so strokes vanish right away.
    private int rubSent = 0;
    private long rubAt = 0;

    private void reportRub() {
        if (eraseMode == REGION || (strokeByButton && HostLog.buttonDouble)) return; // erases when the pen lifts
        long now = SystemClock.uptimeMillis();
        if (now - rubAt < 40) return;
        int from = Math.max(0, rubSent - 2); // joined to the last report
        float[] xy = new float[cur.size() - from];
        for (int i = 0; i + 1 < xy.length; i += 2) {
            xy[i] = sx(cur.get(from + i));
            xy[i + 1] = sy(cur.get(from + i + 1));
        }
        rubSent = cur.size();
        rubAt = now;
        listener.onRub(xy, eraseMode);
    }

    /** Add a finished stroke to the cache, without drawing the rest of it again. */
    private void bake(Mark m) {
        if (cacheDirty || cache == null) return; // drawn whole next time, with this stroke
        Canvas c = new Canvas(cache);
        c.translate(0, -barH);
        inkFor(m.width, m.argb, m.marker);
        drawPoly(c, m.pts, ink, true);
    }

    /** Redraw just where the stroke's new points are (from index `from` in cur). */
    private void invalidateFrom(int from) {
        float minX = Float.MAX_VALUE, minY = Float.MAX_VALUE, maxX = -Float.MAX_VALUE, maxY = -Float.MAX_VALUE;
        for (int i = Math.max(0, from - 2); i + 1 < cur.size(); i += 2) { // joined to the last point drawn
            minX = Math.min(minX, cur.get(i)); maxX = Math.max(maxX, cur.get(i));
            minY = Math.min(minY, cur.get(i + 1)); maxY = Math.max(maxY, cur.get(i + 1));
        }
        if (minX > maxX) return;
        int pad = (int) Math.ceil(strokeErases ? rubRadius() + 2 * dp : Math.max(8 * dp, penPx * zoom)) + 3;
        invalidate(new Rect((int) minX - pad, (int) minY - pad, (int) maxX + pad, (int) maxY + pad));
    }

    // For the report: from the pen's point to the box drawing it (the screen itself comes after that).
    private long pointAt = 0, lagSum = 0, lagMax = 0, lagCount = 0;
    private boolean onGpu = false;

    String timing() {
        if (lagCount == 0) return "nothing written yet";
        return lagSum / lagCount + " ms on average, " + lagMax + " ms at most, " + lagCount + " updates, drawn by the " + (onGpu ? "GPU" : "CPU");
    }

    @Override
    protected void onDraw(Canvas c) {
        c.drawRect(0, 0, boxW, boxH, white);
        if (cacheDirty || cache == null) drawCache();
        if (cache != null) c.drawBitmap(cache, 0, barH, null);
        if (drawing && !cur.isEmpty()) {
            // The stroke being written, or the eraser's path.
            c.save();
            c.clipRect(0, barH, boxW, boxH);
            if (strokeErases && eraseMode == REGION) {
                rub.setStrokeWidth(2 * dp);
                c.drawPath(live, rub); // the line being drawn around what goes
            } else if (strokeErases) {
                // Only a ring, the size of what it erases, so the strokes can be seen going.
                int n = cur.size();
                rub.setStrokeWidth(2 * dp);
                c.drawCircle(cur.get(n - 2), cur.get(n - 1), rubRadius(), rub);
            } else {
                inkFor(penPx * thin(), penArgb, penMarker);
                c.drawPath(live, ink);
            }
            c.restore();
        }
        if (drawing && pointAt > 0) {
            lagSum += SystemClock.uptimeMillis() - pointAt;
            lagMax = Math.max(lagMax, SystemClock.uptimeMillis() - pointAt);
            lagCount++;
            pointAt = 0;
            onGpu = c.isHardwareAccelerated();
        }
        c.drawLine(0, barH, boxW, barH, line);
        c.drawRoundRect(new RectF(0.75f * dp, 0.75f * dp, boxW - 0.75f * dp, boxH - 0.75f * dp), 8 * dp, 8 * dp, line);
        String[] labels = {"\u2725", "\u2191", "\u2190", "\u2192", "\u21B5", eraser ? "Eraser" : "Pen", "", "\u2212", zoomLabel(zoom), "+", new String[]{"S", "M", "L"}[height], "\u2715"};
        for (int b = 0; b < B_COUNT; b++) {
            RectF r = button(b);
            if (b == B_SIZE) { // a thick line: the pen is magnified too; a thin one: its real size
                bar.setStrokeWidth((realPen ? 1.5f : 7) * dp);
                c.drawLine(r.centerX() - 13 * dp, r.centerY(), r.centerX() + 13 * dp, r.centerY(), bar);
                continue;
            }
            label(c, labels[b], b == B_ZOOM ? r.centerX() - 7 * dp : r.centerX(), r.centerY());
            if (b == B_ZOOM) { // a small arrow: it opens a list
                float x = r.centerX() + (7 + text.measureText(labels[b]) / 2 / dp) * dp, y = r.centerY();
                Path arrow = new Path();
                arrow.moveTo(x - 5 * dp, y - 3 * dp);
                arrow.lineTo(x + 5 * dp, y - 3 * dp);
                arrow.lineTo(x, y + 4 * dp);
                arrow.close();
                c.drawPath(arrow, text);
            }
            if (b == B_TOOL && eraser) c.drawRoundRect(new RectF(r.left + 4 * dp, r.top + 5 * dp, r.right - 4 * dp, r.bottom - 5 * dp), 6 * dp, 6 * dp, line);
        }
        for (int b : SECTIONS) c.drawLine(button(b).left, 9 * dp, button(b).left, barH - 9 * dp, line);
        if (zoomList) drawZoomList(c);
    }

    private void drawZoomList(Canvas c) {
        RectF all = zoomItem(0);
        all.union(zoomItem(ZOOMS - 1));
        c.drawRect(all, white);
        for (int n = 0; n < ZOOMS; n++) {
            RectF r = zoomItem(n);
            float z = ZOOM_MIN + n * ZOOM_STEP;
            if (z == zoom) { // the one in use: white on black
                c.drawRoundRect(new RectF(r.left + 4 * dp, r.top + 4 * dp, r.right - 4 * dp, r.bottom - 4 * dp), 6 * dp, 6 * dp, text);
                text.setColor(0xFFFFFFFF);
            }
            label(c, zoomLabel(z), r.centerX(), r.centerY());
            text.setColor(0xFF000000);
        }
        c.drawRect(all, line);
    }

    /** Text with its middle at x, y. */
    private void label(Canvas c, String s, float x, float y) {
        Paint.FontMetrics fm = text.getFontMetrics();
        c.drawText(s, x, y - (fm.ascent + fm.descent) / 2, text);
    }

    private static String zoomLabel(float zoom) {
        return (zoom == Math.floor(zoom) ? String.valueOf((int) zoom) : String.valueOf(zoom)) + "\u00D7";
    }

    /** screen: points are screen pixels (stored strokes); else view pixels (the stroke being written). */
    private void drawPoly(Canvas c, float[] p, Paint paint, boolean screen) {
        if (p.length < 2) return;
        Path path = new Path();
        path.moveTo(screen ? vx(p[0]) : p[0], screen ? vy(p[1]) : p[1]);
        for (int i = 2; i + 1 < p.length; i += 2) path.lineTo(screen ? vx(p[i]) : p[i], screen ? vy(p[i + 1]) : p[i + 1]);
        if (p.length == 2) path.lineTo((screen ? vx(p[0]) : p[0]) + 0.5f, screen ? vy(p[1]) : p[1]);
        c.drawPath(path, paint);
    }

    // ------------------------------------------------------------------ touch

    private int downButton = -1;
    private float downRawX, downRawY;
    private int downLpX, downLpY;
    private boolean strokeErases = false; // the stroke being made is an eraser's
    private int eraseMode = STROKE; // which one
    private boolean strokeByButton = false; // made with the stylus button held

    private static boolean buttonHeld(MotionEvent ev) {
        return (ev.getButtonState() & (MotionEvent.BUTTON_STYLUS_PRIMARY | MotionEvent.BUTTON_STYLUS_SECONDARY)) != 0;
    }

    // Buttons with a finger (an option). Not while the pen is at the box, and only with a single
    // finger, so a hand resting on the bar while writing presses nothing.
    private boolean fingerButtons = false;
    private int fingerButton = -1;

    void setFingerButtons(boolean on) {
        fingerButtons = on;
        if (!on) fingerButton = -1;
    }

    private boolean onFingerTouch(MotionEvent ev) {
        int a = ev.getActionMasked();
        if (a == MotionEvent.ACTION_DOWN) {
            fingerButton = fingerButtons && !penNear ? buttonAt(ev.getX(), ev.getY()) : -1;
            if (zoomList && fingerButtons && !penNear && fingerButton < 0) closeZoomList();
            downRawX = ev.getRawX();
            downRawY = ev.getRawY();
            downLpX = lp.x;
            downLpY = lp.y;
            return true;
        }
        if (fingerButton < 0) return true;
        if (a == MotionEvent.ACTION_MOVE && fingerButton == B_MOVE && !penNear) {
            moveBox(ev);
            return true;
        }
        boolean up = a == MotionEvent.ACTION_UP;
        if (up || a == MotionEvent.ACTION_CANCEL || a == MotionEvent.ACTION_POINTER_DOWN || penNear) {
            int b = fingerButton;
            fingerButton = -1;
            if (b == B_MOVE) {
                dragged = true;
                listener.onRect(rect());
            } else if (up && !penNear && buttonAt(ev.getX(), ev.getY()) == b) {
                tapButton(b);
            }
        }
        return true;
    }

    /** Drag the box to where the pen or finger has moved since it touched the move button. */
    private void moveBox(MotionEvent ev) {
        lp.x = Math.max(0, Math.min(screenW - boxW, downLpX + Math.round(ev.getRawX() - downRawX)));
        lp.y = Math.max(0, Math.min(screenH - boxH, downLpY + Math.round(ev.getRawY() - downRawY)));
        try {
            wm.updateViewLayout(this, lp);
        } catch (Exception ignored) {
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    @Override
    public boolean onTouchEvent(MotionEvent ev) {
        OwnTouches.note(ev);
        int a = ev.getActionMasked();
        int tool = ev.getToolType(0);
        // Only the pen writes (a resting hand can't). A finger may use the bar's buttons, if that's on.
        if (tool != MotionEvent.TOOL_TYPE_STYLUS && tool != MotionEvent.TOOL_TYPE_ERASER) return onFingerTouch(ev);
        fingerButton = -1;
        float x = ev.getX(), y = ev.getY();
        if (a == MotionEvent.ACTION_DOWN) {
            setPenNear(true);
            downButton = buttonAt(x, y);
            downRawX = ev.getRawX();
            downRawY = ev.getRawY();
            downLpX = lp.x;
            downLpY = lp.y;
            if (downButton == B_MOVE) setPenOnFrame(true);
            if (zoomList && downButton < 0) {
                closeZoomList(); // a tap beside the list only closes it: no ink
            } else if (downButton < 0 && y > barH) {
                drawing = true;
                boolean end = tool == MotionEvent.TOOL_TYPE_ERASER;
                strokeByButton = !end && buttonHeld(ev);
                strokeErases = eraser || end || strokeByButton;
                eraseMode = end ? endEraser : strokeByButton ? buttonEraser : mainEraser;
                cur.clear();
                curP.clear();
                live.rewind();
                EinkFast.set(getContext(), true); // on already if the pen hovered first
                requestUnbufferedDispatch(ev); // points as they come, not once per screen update
                addPoint(x, y, ev.getPressure());
                pointAt = ev.getEventTime();
                invalidateFrom(0);
                rubSent = 0;
                rubAt = 0;
                if (strokeErases) reportRub();
            }
            return true;
        }
        if (a == MotionEvent.ACTION_MOVE) {
            if (drawing) {
                if (!strokeErases && buttonHeld(ev) && ev.getEventTime() - ev.getDownTime() < 150) {
                    // Android can report the button a moment after the pen touches.
                    strokeByButton = strokeErases = true;
                    eraseMode = buttonEraser;
                }
                int from = cur.size();
                for (int h = 0; h < ev.getHistorySize(); h++) addPoint(ev.getHistoricalX(h), ev.getHistoricalY(h), ev.getHistoricalPressure(h));
                addPoint(x, y, ev.getPressure());
                if (pointAt == 0) pointAt = ev.getEventTime(); // the oldest point not drawn yet
                invalidateFrom(from);
                if (strokeErases) reportRub();
            } else if (downButton == B_MOVE) {
                moveBox(ev);
            }
            return true;
        }
        if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) {
            boolean up = a == MotionEvent.ACTION_UP;
            if (drawing) {
                drawing = false;
                if (up || strokeErases) finishStroke(); // what was rubbed is gone from the box already
                else invalidate();
                cur.clear();
                curP.clear();
                live.rewind();
                pointAt = 0;
                Runnable ready = pageReady;
                pageReady = null;
                if (ready != null) ready.run();
            } else if (downButton == B_MOVE) {
                dragged = true;
                listener.onRect(rect());
                main.postDelayed(frameLeft, 1500);
            } else if (up && downButton >= 0 && buttonAt(x, y) == downButton) {
                tapButton(downButton);
            }
            downButton = -1;
            // If no hover follows, the pen has left.
            main.removeCallbacks(penLeft);
            main.postDelayed(penLeft, 1500);
            return true;
        }
        return true;
    }

    // The pen near the box: the page picture isn't renewed meanwhile (it would slow the writing).
    private boolean penNear = false;
    private final Runnable penLeft = () -> setPenNear(false);

    private void setPenNear(boolean on) {
        main.removeCallbacks(penLeft);
        if (on == penNear) return;
        penNear = on;
        // Fast screen updates all the while the pen is at the box: switching for each stroke held up its start.
        EinkFast.set(getContext(), on || frameDrag);
        if (listener != null) listener.onPenNear(on);
    }

    @Override
    public boolean onHoverEvent(MotionEvent ev) {
        if (ev.getActionMasked() == MotionEvent.ACTION_HOVER_EXIT) {
            main.removeCallbacks(penLeft);
            main.postDelayed(penLeft, 600); // the pen may just be touching down
            if (penOnFrame) main.postDelayed(frameLeft, 400);
        } else {
            setPenNear(true);
            setPenOnFrame(buttonAt(ev.getX(), ev.getY()) == B_MOVE);
        }
        return true;
    }

    private void addPoint(float x, float y, float p) {
        y = Math.max(barH, y);
        if (cur.isEmpty()) {
            live.moveTo(x, y);
            live.lineTo(x + 0.5f, y); // a dot shows too
        } else {
            live.lineTo(x, y);
        }
        cur.add(x);
        cur.add(y);
        curP.add(p);
    }

    private void finishStroke() {
        int n = curP.size();
        if (n == 0) return;
        float[] scr = new float[n * 2];
        for (int i = 0; i < n; i++) {
            scr[2 * i] = sx(cur.get(2 * i));
            scr[2 * i + 1] = sy(cur.get(2 * i + 1));
        }
        if (strokeErases) {
            invalidate(); // the eraser's path goes; what it erased is painted out (erased())
            if (strokeByButton && HostLog.buttonDouble) listener.onLasso();
            else listener.onErase(scr, eraseMode);
            return;
        }
        float[] xyp = new float[n * 3];
        for (int i = 0; i < n; i++) {
            xyp[3 * i] = scr[2 * i];
            xyp[3 * i + 1] = scr[2 * i + 1];
            xyp[3 * i + 2] = curP.get(i);
        }
        float thin = thin();
        marks.add(new Mark(scr, penPx * thin, penArgb, penMarker, ++strokeNo));
        listener.onStroke(xyp, thin);
        bake(marks.get(marks.size() - 1));
        invalidate();
    }

    private void newLine() {
        fx = lineLeft;
        fy += frameH(); // placeFrame keeps it on the page
    }

    private void closeZoomList() {
        zoomList = false;
        invalidate();
    }

    private void setZoom(float z) {
        zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
        placeFrame();
        listener.onPrefs(zoom, realPen, height);
    }

    private void tapButton(int b) {
        boolean listWas = zoomList;
        if (listWas) closeZoomList(); // any button closes it
        if (b >= B_ZOOM_ITEM) {
            setZoom(ZOOM_MIN + (b - B_ZOOM_ITEM) * ZOOM_STEP);
            return;
        }
        switch (b) {
            case B_ZOOM: zoomList = !listWas; invalidate(); break;
            case B_UP: fy -= frameH(); placeFrame(); listener.onPlaced(); break;
            case B_LEFT: fx -= frameW() * 0.5f; placeFrame(); listener.onPlaced(); break;
            case B_RIGHT: fx += frameW() * 0.5f; placeFrame(); listener.onPlaced(); break;
            case B_NEWLINE: newLine(); placeFrame(); listener.onPlaced(); break;
            case B_TOOL: eraser = !eraser; invalidate(); if (eraser) listener.onEraser(); break;
            case B_SIZE: realPen = !realPen; invalidate(); listener.onPrefs(zoom, realPen, height); break;
            case B_MINUS: setZoom(zoom - ZOOM_STEP); break;
            case B_PLUS: setZoom(zoom + ZOOM_STEP); break;
            case B_HEIGHT: configure((height + 1) % 3, zoom); listener.onPrefs(zoom, realPen, height); break;
            case B_CLOSE: listener.onCloseTapped(); break;
            default: break;
        }
    }

    /** The frame over the page: an outline, see-through, dragged from anywhere inside it. */
    private final class FrameView extends View {
        private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);

        FrameView(Context ctx) {
            super(ctx);
            p.setStyle(Paint.Style.STROKE);
        }

        @SuppressLint("ClickableViewAccessibility")
        @Override
        public boolean onTouchEvent(MotionEvent ev) {
            OwnTouches.note(ev);
            return onFrameTouch(ev);
        }

        @Override
        public boolean onHoverEvent(MotionEvent ev) {
            return onFrameHover(ev);
        }

        @Override
        protected void onDraw(Canvas c) {
            // The line runs along the middle of the border; at the edge of the screen it stays in view.
            float half = FRAME_BORDER * dp / 2;
            Rect f = frameRect();
            float l = Math.max(0, f.left) - frameLp.x + half, t = Math.max(0, f.top) - frameLp.y + half;
            float r = Math.min(screenW, f.right) - frameLp.x - half, b = Math.min(screenH, f.bottom) - frameLp.y - half;
            p.setStrokeCap(Paint.Cap.BUTT);
            p.setColor(0xFFFFFFFF); // a white edge on both sides, so it stands out from ink and ruled lines
            p.setStrokeWidth(FRAME_BORDER * dp);
            c.drawRect(l, t, r, b, p);
            p.setColor(0xFF000000);
            p.setStrokeWidth(3 * dp);
            c.drawRect(l, t, r, b, p);
            // Heavy corners.
            float n = Math.min(24 * dp, Math.min(r - l, b - t) / 3);
            p.setStrokeCap(Paint.Cap.SQUARE);
            p.setStrokeWidth(6 * dp);
            for (int k = 0; k < 4; k++) {
                float x = k % 2 == 0 ? l : r, y = k < 2 ? t : b;
                c.drawLine(x, y, k % 2 == 0 ? x + n : x - n, y, p);
                c.drawLine(x, y, x, k < 2 ? y + n : y - n, p);
            }
            drawTab(c);
        }

        /** The tab, joined to the frame's line: black with white grip lines and a white edge. */
        private void drawTab(Canvas c) {
            Rect at = tabRect(tabBelow);
            float w = at.width(), h = at.height(), edge = 2 * dp, round = 7 * dp;
            c.save();
            c.translate(at.left - frameLp.x, at.top - frameLp.y);
            if (tabBelow) c.scale(1, -1, w / 2, h / 2);
            c.clipRect(0, 0, w, h);
            // Rounded at the outer end only: the other end runs into the frame's line.
            p.setStyle(Paint.Style.FILL);
            p.setColor(0xFFFFFFFF);
            c.drawRoundRect(new RectF(0, 0, w, h - TAB_OVER * dp + 0.5f * dp), round, round, p);
            p.setColor(0xFF000000);
            c.drawRoundRect(new RectF(edge, edge, w - edge, h + round), round - edge, round - edge, p);
            p.setColor(0xFFFFFFFF);
            p.setStyle(Paint.Style.STROKE);
            p.setStrokeCap(Paint.Cap.ROUND);
            p.setStrokeWidth(2 * dp);
            for (int i = 0; i < 3; i++) {
                float y = (7 + 5 * i) * dp;
                c.drawLine(w / 2 - 12 * dp, y, w / 2 + 12 * dp, y, p);
            }
            c.restore();
        }

        @Override
        protected void onAttachedToWindow() {
            super.onAttachedToWindow();
            TouchRegion.limit(this, catches); // the page beside the tab can be written on
        }
    }
}
