package com.sntoolbar;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.RectF;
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
 * MagWrite: a dashed frame on the page shows where the writing goes; you write in a big box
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
        /** A finished stroke: x, y, pressure triples in screen pixels. */
        void onStroke(float[] xyp);
        /** An eraser stroke in the box: x, y pairs in screen pixels (the page under the frame). */
        void onErase(float[] xy);
        void onCloseTapped();
        void onPrefs(float zoom);
        /** The box's rectangle (no ink there). */
        void onRect(Rect box);
        /** The frame's rectangle: no ink there, so dragging it never marks the page. */
        void onFrame(Rect frame);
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
        final int no; // written: its number since the box opened; erased: the last number before it
        Mark(float[] pts, float width, int argb, boolean marker, int no) {
            this.pts = pts;
            this.width = width;
            this.argb = argb;
            this.marker = marker;
            this.no = no;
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

    private final Paint white = new Paint(), line = new Paint(Paint.ANTI_ALIAS_FLAG), ink = new Paint(Paint.ANTI_ALIAS_FLAG),
            rub = new Paint(Paint.ANTI_ALIAS_FLAG), text = new Paint(Paint.ANTI_ALIAS_FLAG), bmp = new Paint(Paint.FILTER_BITMAP_FLAG);
    private float penPx = 0;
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

    private int heightFor(int height) {
        float[] hf = {0.16f, 0.22f, 0.3f};
        return Math.round(screenH * hf[Math.max(0, Math.min(2, height))]) + barH;
    }

    /** The height or zoom was changed in Settings while the boxes are open: use it at once. */
    void configure(int height, float zoom) {
        if (!attached) return;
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
    void open(int height, float zoom, float x, float y) {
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
        penPx = mm > 0 ? mm / 25.4f * m.xdpi : 0;
        penArgb = argb;
        penMarker = marker;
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
            marks.add(new Mark(java.util.Arrays.copyOfRange(f, 1, f.length), f[0], 0xFFFFFFFF, false, strokeNo));
        }
        redraw();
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
        if (attached) moveFrame();
    };

    // The pen over something it can drag (the frame, or the box's move button): ink is blocked on the
    // whole page from the moment it hovers there. Blocking it only when the pen touches is too late:
    // the stroke has already begun by then (the toolbar's pull tab works the same way).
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
            main.postDelayed(frameLeft, 400); // the pen may just be touching down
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

    private Rect frameRect() {
        return new Rect(frameLp.x, frameLp.y, frameLp.x + frameLp.width, frameLp.y + frameLp.height);
    }

    /**
     * The box is at the top of the screen while the frame reaches below three quarters of the
     * screen, else at the bottom (it switches as the frame is dragged across). If the box is so tall
     * that its place at the bottom starts higher than that, the line is its top edge, so it never
     * covers the frame. A box moved by hand stays put until the frame crosses the line or is under it.
     */
    private void placeBox() {
        float line = Math.min(screenH * 0.75f, bottomY()), bottom = fy + frameH();
        // Going back up it must clear the line by a little, so the box doesn't flicker between the two.
        boolean low = frameLow ? bottom > line - 12 * dp : bottom > line;
        boolean crossed = low != frameLow;
        frameLow = low;
        Rect f = new Rect(Math.round(fx), Math.round(fy), Math.round(fx + frameW()), Math.round(bottom));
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

    /** Put the frame at fx, fy (kept on the page), its no-ink area with it, and show what's in it. */
    private void placeFrame() {
        moveFrame();
        if (attached) listener.onFrame(frameRect());
    }

    private void moveFrame() {
        fx = Math.max(0, Math.min(screenW - frameW(), fx));
        fy = Math.max(0, Math.min(screenH - frameH(), fy));
        int pad = Math.round(3 * dp);
        frameLp.x = Math.round(fx) - pad;
        frameLp.y = Math.round(fy) - pad;
        frameLp.width = Math.round(frameW()) + 2 * pad;
        frameLp.height = Math.round(frameH()) + 2 * pad;
        if (attached) {
            try {
                wm.updateViewLayout(frame, frameLp);
            } catch (Exception ignored) {
            }
        }
        frame.invalidate();
        placeBox();
        redraw();
    }

    // Bar buttons, left to right.
    private static final int B_MOVE = 0, B_UP = 1, B_LEFT = 2, B_RIGHT = 3, B_NEWLINE = 4, B_TOOL = 5, B_MINUS = 6, B_ZOOM = 7, B_PLUS = 8,
            B_CLOSE = 9, B_COUNT = 10;

    private RectF button(int b) {
        float w = boxW / (float) B_COUNT;
        return new RectF(b * w, 0, (b + 1) * w, barH);
    }

    private int buttonAt(float x, float y) {
        if (y > barH) return -1;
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
        for (Mark m : marks) {
            inkFor(m.width, m.argb, m.marker);
            drawPoly(c, m.pts, ink, true);
        }
        cacheDirty = false;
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
        int pad = (int) Math.ceil(Math.max(8 * dp, penPx * zoom)) + 3;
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
            if (strokeErases) rub.setStrokeWidth(8 * dp);
            else inkFor(penPx, penArgb, penMarker);
            c.drawPath(live, strokeErases ? rub : ink);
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
        String[] labels = {"\u2725", "\u2191", "\u2190", "\u2192", "\u21B5", eraser ? "Eraser" : "Pen", "\u2212", zoomLabel(), "+", "\u2715"};
        for (int b = 0; b < B_COUNT; b++) {
            RectF r = button(b);
            Paint.FontMetrics fm = text.getFontMetrics();
            c.drawText(labels[b], r.centerX(), r.centerY() - (fm.ascent + fm.descent) / 2, text);
            if (b == B_TOOL && eraser) c.drawRoundRect(new RectF(r.left + 4 * dp, r.top + 5 * dp, r.right - 4 * dp, r.bottom - 5 * dp), 6 * dp, 6 * dp, line);
        }
    }

    private String zoomLabel() {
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
            if (downButton < 0 && y > barH) {
                drawing = true;
                strokeErases = eraser || tool == MotionEvent.TOOL_TYPE_ERASER;
                cur.clear();
                curP.clear();
                live.rewind();
                EinkFast.set(getContext(), true); // on already if the pen hovered first
                requestUnbufferedDispatch(ev); // points as they come, not once per screen update
                addPoint(x, y, ev.getPressure());
                pointAt = ev.getEventTime();
                invalidateFrom(0);
            }
            return true;
        }
        if (a == MotionEvent.ACTION_MOVE) {
            if (drawing) {
                int from = cur.size();
                for (int h = 0; h < ev.getHistorySize(); h++) addPoint(ev.getHistoricalX(h), ev.getHistoricalY(h), ev.getHistoricalPressure(h));
                addPoint(x, y, ev.getPressure());
                if (pointAt == 0) pointAt = ev.getEventTime(); // the oldest point not drawn yet
                invalidateFrom(from);
            } else if (downButton == B_MOVE) {
                moveBox(ev);
            }
            return true;
        }
        if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) {
            boolean up = a == MotionEvent.ACTION_UP;
            if (drawing) {
                drawing = false;
                if (up) finishStroke();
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
            invalidate(); // the eraser's path goes; what it erased goes once NOTE has deleted it (erased())
            listener.onErase(scr);
            return;
        }
        float[] xyp = new float[n * 3];
        for (int i = 0; i < n; i++) {
            xyp[3 * i] = scr[2 * i];
            xyp[3 * i + 1] = scr[2 * i + 1];
            xyp[3 * i + 2] = curP.get(i);
        }
        marks.add(new Mark(scr, penPx, penArgb, penMarker, ++strokeNo));
        listener.onStroke(xyp);
        bake(marks.get(marks.size() - 1));
        invalidate();
    }

    private void newLine() {
        fx = lineLeft;
        fy += frameH(); // placeFrame keeps it on the page
    }

    private void tapButton(int b) {
        switch (b) {
            case B_UP: fy -= frameH(); placeFrame(); listener.onPlaced(); break;
            case B_LEFT: fx -= frameW() * 0.5f; placeFrame(); listener.onPlaced(); break;
            case B_RIGHT: fx += frameW() * 0.5f; placeFrame(); listener.onPlaced(); break;
            case B_NEWLINE: newLine(); placeFrame(); listener.onPlaced(); break;
            case B_TOOL: eraser = !eraser; invalidate(); break;
            case B_MINUS: zoom = Math.max(1.5f, zoom - 0.5f); placeFrame(); listener.onPrefs(zoom); break;
            case B_PLUS: zoom = Math.min(6f, zoom + 0.5f); placeFrame(); listener.onPrefs(zoom); break;
            case B_CLOSE: listener.onCloseTapped(); break;
            default: break;
        }
    }

    /** The frame over the page: a dashed outline, see-through, dragged from anywhere inside it. */
    private final class FrameView extends View {
        private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);

        FrameView(Context ctx) {
            super(ctx);
            p.setColor(0xFF000000);
            p.setStyle(Paint.Style.STROKE);
            p.setStrokeWidth(2 * dp);
            p.setPathEffect(new DashPathEffect(new float[]{8 * dp, 5 * dp}, 0));
        }

        @SuppressLint("ClickableViewAccessibility")
        @Override
        public boolean onTouchEvent(MotionEvent ev) {
            return onFrameTouch(ev);
        }

        @Override
        public boolean onHoverEvent(MotionEvent ev) {
            return onFrameHover(ev);
        }

        @Override
        protected void onDraw(Canvas c) {
            float h = 1.5f * dp;
            c.drawRect(h, h, getWidth() - h, getHeight() - h, p);
        }
    }
}
