package com.sntoolbar;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.RectF;
import android.os.Build;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * MV2 (two boxes): a dashed frame on the page shows where the writing goes; you write in a big box
 * elsewhere (at the bottom by default) and each stroke lands in the frame, shrunk by the zoom.
 *
 * Two ways for a stroke to reach the page:
 *  - live: the pen's movement is passed on to the page as pen input as you write, so NOTE draws it
 *    itself (experimental: NOTE may only draw what the real pen hardware reports);
 *  - after each stroke: the stroke is handed to JS when the pen lifts, which adds it to the page.
 * The frame lets touches through; the box shows only what's been written in it (no page picture,
 * so nothing to load or refresh: the page itself shows the result in the frame).
 *
 * Bar (top of the box): move, line up, left, right, new line, pen/eraser, zoom −, zoom, zoom +, ✕.
 */
@SuppressLint("ViewConstructor")
final class MV2Window extends View {

    interface Listener {
        /** A finished stroke: x, y, pressure triples in screen pixels. live: it was passed on as it was written. */
        void onStroke(float[] xyp, boolean live);
        /** An eraser stroke in the box: x, y pairs in screen pixels (the page under the frame). */
        void onErase(float[] xy);
        void onCloseTapped();
        void onPrefs(float zoom);
        /** The box's rectangle (no ink there). */
        void onRect(Rect box);
        /** Something to note for Diagnostics. */
        void onLog(String s);
    }

    private final Listener listener;
    private final WindowManager wm;
    private final WindowManager.LayoutParams lp, frameLp;
    private final FrameView frame;
    private final float dp;
    private final int screenW, screenH;
    private boolean attached = false;
    private final ExecutorService inject = Executors.newSingleThreadExecutor();
    private android.app.Instrumentation instr;

    private int boxW, boxH, barH;
    private float zoom = 3f;
    private boolean live = true;
    private boolean eraser = false;
    private boolean autoAdvance = true;
    // The frame on the page (screen pixels).
    private float fx, fy;
    private int lineLeft; // where a new line starts

    // Strokes written in this session, in screen pixels (shown in the box where they are on the page).
    private final List<float[]> strokes = new ArrayList<>();
    private final List<Float> cur = new ArrayList<>();
    private final List<Float> curP = new ArrayList<>();
    private boolean drawing = false;
    private long downTime;
    private int injected = 0, injectFailed = 0;
    private String injectError = "";

    private final Paint white = new Paint(), line = new Paint(Paint.ANTI_ALIAS_FLAG), ink = new Paint(Paint.ANTI_ALIAS_FLAG),
            rub = new Paint(Paint.ANTI_ALIAS_FLAG), text = new Paint(Paint.ANTI_ALIAS_FLAG), guide = new Paint(Paint.ANTI_ALIAS_FLAG);
    private float penPx = 0;

    MV2Window(Context ctx, Listener listener) {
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
        guide.setColor(0xFFBBBBBB);
        guide.setStyle(Paint.Style.STROKE);
        guide.setStrokeWidth(1f * dp);
        guide.setPathEffect(new DashPathEffect(new float[]{4 * dp, 6 * dp}, 0));
        text.setColor(0xFF000000);
        text.setTextAlign(Paint.Align.CENTER);
        text.setTextSize(17 * dp);
        int type = Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
        lp = new WindowManager.LayoutParams(1, 1, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        // The frame: drawn on the page, touches go straight through to the note.
        frameLp = new WindowManager.LayoutParams(1, 1, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        frameLp.gravity = Gravity.TOP | Gravity.START;
        frame = new FrameView(ctx);
    }

    boolean isOpen() {
        return attached;
    }

    /** Show both boxes. height: 0 small, 1 medium, 2 large (the writing box). */
    void open(int height, float zoom, boolean live, boolean autoAdvance) {
        float[] hf = {0.16f, 0.22f, 0.3f};
        barH = Math.round(46 * dp);
        boxW = Math.round(screenW * 0.94f);
        boxH = Math.round(screenH * hf[Math.max(0, Math.min(2, height))]) + barH;
        this.zoom = zoom >= 1.5f ? zoom : 3f;
        this.live = live;
        this.autoAdvance = autoAdvance;
        lp.width = boxW;
        lp.height = boxH;
        lp.x = (screenW - boxW) / 2;
        lp.y = screenH - boxH - Math.round(24 * dp);
        lineLeft = Math.round(screenW * 0.06f);
        fx = lineLeft;
        fy = Math.round(screenH * 0.12f);
        strokes.clear();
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
        attached = false;
        strokes.clear();
        EinkFast.set(getContext(), false);
    }

    void setPen(float mm, int argb) {
        DisplayMetrics m = getResources().getDisplayMetrics();
        penPx = mm > 0 ? mm / 25.4f * m.xdpi : 0;
        ink.setColor(argb);
        invalidate();
    }

    void setLive(boolean on) {
        live = on;
    }

    String injectStats() {
        return injected + " events passed on" + (injectFailed > 0 ? ", " + injectFailed + " failed (" + injectError + ")" : "");
    }

    Rect rect() {
        return new Rect(lp.x, lp.y, lp.x + boxW, lp.y + boxH);
    }

    // ------------------------------------------------------------------ geometry

    private float frameW() { return boxW / zoom; }
    private float frameH() { return (boxH - barH) / zoom; }

    /** Box point (view) -> screen point under the frame. */
    private float sx(float vx) { return fx + vx / zoom; }
    private float sy(float vy) { return fy + (vy - barH) / zoom; }
    private float vx(float sx) { return (sx - fx) * zoom; }
    private float vy(float sy) { return (sy - fy) * zoom + barH; }

    private void placeFrame() {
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
        invalidate();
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

    @Override
    protected void onDraw(Canvas c) {
        c.drawRect(0, 0, boxW, boxH, white);
        c.save();
        c.clipRect(0, barH, boxW, boxH);
        // Writing guide: a baseline at two thirds of the height.
        float base = barH + (boxH - barH) * 0.7f;
        c.drawLine(0, base, boxW, base, guide);
        // The pen as it will look on the page, magnified like the frame.
        ink.setStrokeWidth(penPx > 0 ? Math.max(1f, penPx * zoom) : 2 * dp);
        for (float[] s : strokes) drawPoly(c, s, ink, true);
        if (!cur.isEmpty()) {
            float[] p = new float[cur.size()];
            for (int i = 0; i < p.length; i++) p[i] = cur.get(i);
            if (eraser) {
                rub.setStrokeWidth(8 * dp);
                drawPoly(c, p, rub, false);
            } else {
                drawPoly(c, p, ink, false);
            }
        }
        c.restore();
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

    @SuppressLint("ClickableViewAccessibility")
    @Override
    public boolean onTouchEvent(MotionEvent ev) {
        int a = ev.getActionMasked();
        int tool = ev.getToolType(0);
        boolean pen = tool == MotionEvent.TOOL_TYPE_STYLUS || tool == MotionEvent.TOOL_TYPE_ERASER;
        float x = ev.getX(), y = ev.getY();
        if (a == MotionEvent.ACTION_DOWN) {
            downButton = buttonAt(x, y);
            downRawX = ev.getRawX();
            downRawY = ev.getRawY();
            downLpX = lp.x;
            downLpY = lp.y;
            if (downButton < 0 && y > barH && pen) {
                drawing = true;
                cur.clear();
                curP.clear();
                boolean erase = eraser || tool == MotionEvent.TOOL_TYPE_ERASER;
                cur.add(x);
                cur.add(y);
                curP.add(ev.getPressure());
                EinkFast.set(getContext(), true);
                if (live && !erase) {
                    downTime = SystemClock.uptimeMillis();
                    send(MotionEvent.ACTION_DOWN, sx(x), sy(y), ev.getPressure());
                }
                invalidate();
            }
            return true;
        }
        if (a == MotionEvent.ACTION_MOVE) {
            if (drawing) {
                boolean erase = eraser || tool == MotionEvent.TOOL_TYPE_ERASER;
                for (int h = 0; h < ev.getHistorySize(); h++) addPoint(ev.getHistoricalX(h), ev.getHistoricalY(h), ev.getHistoricalPressure(h), erase);
                addPoint(x, y, ev.getPressure(), erase);
                invalidate();
            } else if (downButton == B_MOVE) {
                lp.x = Math.max(0, Math.min(screenW - boxW, downLpX + Math.round(ev.getRawX() - downRawX)));
                lp.y = Math.max(0, Math.min(screenH - boxH, downLpY + Math.round(ev.getRawY() - downRawY)));
                try {
                    wm.updateViewLayout(this, lp);
                } catch (Exception ignored) {
                }
            }
            return true;
        }
        if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) {
            boolean up = a == MotionEvent.ACTION_UP;
            if (drawing) {
                drawing = false;
                boolean erase = eraser || tool == MotionEvent.TOOL_TYPE_ERASER;
                if (live && !erase) {
                    int n = curP.size();
                    send(up ? MotionEvent.ACTION_UP : MotionEvent.ACTION_CANCEL, sx(cur.get(2 * n - 2)), sy(cur.get(2 * n - 1)), 0f);
                }
                EinkFast.set(getContext(), false);
                if (up) finishStroke(erase);
                cur.clear();
                curP.clear();
                invalidate();
            } else if (downButton == B_MOVE) {
                listener.onRect(rect());
            } else if (up && downButton >= 0 && buttonAt(x, y) == downButton) {
                tapButton(downButton);
            }
            downButton = -1;
            return true;
        }
        return true;
    }

    private void addPoint(float x, float y, float p, boolean erase) {
        cur.add(x);
        cur.add(Math.max(barH, y));
        curP.add(p);
        if (live && !erase) send(MotionEvent.ACTION_MOVE, sx(x), sy(Math.max(barH, y)), p);
    }

    private void finishStroke(boolean erase) {
        int n = curP.size();
        if (n == 0) return;
        if (erase) {
            float[] xy = new float[n * 2];
            for (int i = 0; i < n; i++) {
                xy[2 * i] = sx(cur.get(2 * i));
                xy[2 * i + 1] = sy(cur.get(2 * i + 1));
            }
            // Out of the box at once (strokes the eraser passes near); the page is handled in JS.
            float reach = 4 * dp / zoom + 6;
            for (int i = strokes.size() - 1; i >= 0; i--) if (near(strokes.get(i), xy, reach)) strokes.remove(i);
            listener.onErase(xy);
            return;
        }
        float[] scr = new float[n * 2];
        float[] xyp = new float[n * 3];
        float maxVx = 0;
        for (int i = 0; i < n; i++) {
            scr[2 * i] = sx(cur.get(2 * i));
            scr[2 * i + 1] = sy(cur.get(2 * i + 1));
            xyp[3 * i] = scr[2 * i];
            xyp[3 * i + 1] = scr[2 * i + 1];
            xyp[3 * i + 2] = curP.get(i);
            maxVx = Math.max(maxVx, cur.get(2 * i));
        }
        strokes.add(scr);
        listener.onStroke(xyp, live);
        // Auto-advance: writing reached the right fifth of the box, so the frame moves on.
        if (autoAdvance && maxVx > boxW * 0.8f) {
            if (fx + frameW() * 1.5f <= screenW) fx += frameW() * 0.5f;
            else newLine();
            placeFrame();
        }
    }

    private static boolean near(float[] s, float[] path, float r) {
        for (int i = 0; i + 1 < s.length; i += 2)
            for (int j = 0; j + 1 < path.length; j += 2)
                if (Math.abs(s[i] - path[j]) <= r && Math.abs(s[i + 1] - path[j + 1]) <= r) return true;
        return false;
    }

    private void newLine() {
        fx = lineLeft;
        fy += frameH();
        if (fy + frameH() > screenH) fy = Math.round(screenH * 0.12f);
    }

    private void tapButton(int b) {
        switch (b) {
            case B_UP: fy -= frameH(); placeFrame(); break;
            case B_LEFT: fx -= frameW() * 0.5f; placeFrame(); break;
            case B_RIGHT: fx += frameW() * 0.5f; placeFrame(); break;
            case B_NEWLINE: newLine(); placeFrame(); break;
            case B_TOOL: eraser = !eraser; invalidate(); break;
            case B_MINUS: zoom = Math.max(1.5f, zoom - 0.5f); placeFrame(); listener.onPrefs(zoom); break;
            case B_PLUS: zoom = Math.min(6f, zoom + 0.5f); placeFrame(); listener.onPrefs(zoom); break;
            case B_CLOSE: listener.onCloseTapped(); break;
            default: break;
        }
    }

    // ------------------------------------------------------------------ live: pen input passed on

    private void send(int action, float x, float y, float pressure) {
        final long down = downTime;
        inject.execute(() -> {
            try {
                if (instr == null) instr = new android.app.Instrumentation();
                long now = SystemClock.uptimeMillis();
                MotionEvent.PointerProperties[] pp = {new MotionEvent.PointerProperties()};
                pp[0].id = 0;
                pp[0].toolType = MotionEvent.TOOL_TYPE_STYLUS;
                MotionEvent.PointerCoords[] pc = {new MotionEvent.PointerCoords()};
                pc[0].x = x;
                pc[0].y = y;
                pc[0].pressure = Math.max(0.01f, pressure);
                pc[0].size = 1;
                MotionEvent e = MotionEvent.obtain(down, now, action, 1, pp, pc, 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_STYLUS, 0);
                instr.sendPointerSync(e);
                e.recycle();
                injected++;
            } catch (Throwable t) {
                injectFailed++;
                injectError = t.getClass().getSimpleName() + (t.getMessage() != null ? ": " + t.getMessage() : "");
            }
        });
    }

    /** The frame on the page: a dashed outline, see-through, touches pass through. */
    private final class FrameView extends View {
        private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);

        FrameView(Context ctx) {
            super(ctx);
            p.setColor(0xFF000000);
            p.setStyle(Paint.Style.STROKE);
            p.setStrokeWidth(2 * dp);
            p.setPathEffect(new DashPathEffect(new float[]{8 * dp, 5 * dp}, 0));
        }

        @Override
        protected void onDraw(Canvas c) {
            float h = 1.5f * dp;
            c.drawRect(h, h, getWidth() - h, getHeight() - h, p);
        }
    }
}
