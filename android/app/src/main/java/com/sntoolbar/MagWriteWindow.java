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
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;

import java.util.ArrayList;
import java.util.List;

/**
 * MagWrite: a box that shows the page under it magnified (like a magnifying glass). It follows
 * the tool selected (on the toolbar or in NOTE): with a pen, writing in the box is shrunk and
 * added to the page; with an eraser it removes the page's strokes it touches (or, for the region
 * eraser, those inside the loop); with the lasso, a loop selects a rectangle around it. The bar
 * (move, zoom, close) is along the bottom. The page picture and the page changes are handled in
 * JS (src/magwrite.ts); this class only draws the box and reports strokes, in page pixels.
 *
 * Kept on its own (no toolbar code), so it can move to a separate plugin later.
 */
@SuppressLint("ViewConstructor")
final class MagWriteWindow extends View {

    interface Listener {
        /** A written stroke: x, y, pressure triples, in page pixels. */
        void onStroke(float[] xyp);
        /** An eraser path in page pixels (x, y pairs). region: a loop (erase what's inside). */
        void onErase(float[] xy, boolean region);
        /** A lasso loop in page pixels (x, y pairs). */
        void onLasso(float[] xy);
        /** The ✕ button. */
        void onCloseTapped();
        /** The zoom changed (to remember). */
        void onPrefs(float zoom, boolean regionErase);
        /** The box was dragged to a new place (NOTE may need a redraw under the old place). */
        void onMoved();
        /** The box moved or changed size: its screen rect (for the no-ink area). */
        void onRect(Rect r);
    }

    static final float[] ZOOMS = {1.5f, 2f, 3f, 4f};
    /** How far the box's eraser reaches from its path, in mm on the page (JS uses the same). */
    static final float ERASE_REACH_MM = 1.5f;

    private Listener listener; // set in the constructor (not final: a field lambda reads it)
    private final WindowManager wm;
    private final WindowManager.LayoutParams lp;
    private final float dp;
    private final int screenW, screenH;
    private final Handler main = new Handler(Looper.getMainLooper());
    private boolean attached = false;

    private int boxW, boxH, barH;
    private float zoom = 2f;
    static final int MODE_PEN = 0, MODE_ERASE = 1, MODE_REGION = 2, MODE_LASSO = 3;
    private int mode = MODE_PEN;           // the tool selected (sent from JS)
    private boolean regionErase = false;   // kept for the prefs event only
    private Bitmap page;                    // the page picture
    private float pageW, pageH;             // page size in page pixels
    private float k = 1;                    // page pixels per screen pixel

    /** Strokes written since the last page picture, in screen pixels (drawn until it refreshes). */
    private final List<float[]> pending = new ArrayList<>();
    /** Each pending stroke's width (screen px, unzoomed) and color: the pen it was written with. */
    private final List<float[]> pendingPen = new ArrayList<>();
    private final List<Integer> pendingColor = new ArrayList<>();
    /** Each pending stroke's number (1, 2, 3, ... since the box opened). */
    private final List<Integer> pendingNo = new ArrayList<>();
    private int strokeNo = 0;
    /** The pen in use: its width on screen in pixels (unzoomed) and its color. */
    private float penPx = 0;
    private int penArgb = 0xFF000000;
    private final List<Float> cur = new ArrayList<>(); // the stroke being drawn (screen x, y)
    private boolean drawing = false, erasing = false;
    private int strokeMode = MODE_PEN; // the mode of the stroke being drawn
    private final List<Float> curP = new ArrayList<>(); // pressures

    private final Paint white = new Paint(), line = new Paint(Paint.ANTI_ALIAS_FLAG), ink = new Paint(Paint.ANTI_ALIAS_FLAG),
            dash = new Paint(Paint.ANTI_ALIAS_FLAG), rub = new Paint(Paint.ANTI_ALIAS_FLAG), text = new Paint(Paint.ANTI_ALIAS_FLAG), bmp = new Paint(Paint.FILTER_BITMAP_FLAG);

    MagWriteWindow(Context ctx, Listener listener) {
        super(ctx);
        this.listener = listener;
        wm = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
        DisplayMetrics m = ctx.getResources().getDisplayMetrics();
        dp = m.density;
        int[] s = screen(ctx);
        screenW = s[0];
        screenH = s[1];
        white.setColor(0xFFFFFFFF);
        line.setColor(0xFF000000);
        line.setStyle(Paint.Style.STROKE);
        line.setStrokeWidth(1.5f * dp);
        ink.setColor(0xFF000000);
        ink.setStyle(Paint.Style.STROKE);
        ink.setStrokeCap(Paint.Cap.ROUND);
        ink.setStrokeJoin(Paint.Join.ROUND);
        dash.setColor(0xFF000000);
        dash.setStyle(Paint.Style.STROKE);
        dash.setStrokeWidth(1.5f * dp);
        dash.setPathEffect(new DashPathEffect(new float[]{6 * dp, 4 * dp}, 0));
        // The eraser's path: a wide grey band, like an eraser (not a lasso's dashes).
        rub.setColor(0xFFAAAAAA);
        rub.setStyle(Paint.Style.STROKE);
        rub.setStrokeCap(Paint.Cap.ROUND);
        rub.setStrokeJoin(Paint.Join.ROUND);
        text.setColor(0xFF000000);
        text.setTextAlign(Paint.Align.CENTER);
        text.setTextSize(15 * dp);
        int type = Build.VERSION.SDK_INT >= 26
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;
        lp = new WindowManager.LayoutParams(1, 1, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
    }

    private static int[] screen(Context ctx) {
        WindowManager w = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
        DisplayMetrics m = new DisplayMetrics();
        w.getDefaultDisplay().getRealMetrics(m);
        return new int[]{m.widthPixels, m.heightPixels};
    }

    boolean isOpen() {
        return attached;
    }

    /**
     * Show the box centred on cx, cy (screen; -1: the default place). size: 0 small, 1 medium,
     * 2 large.
     */
    void open(int cx, int cy, int size, float zoom, boolean regionErase) {
        float[] wf = {0.5f, 0.6f, 0.8f}, hf = {0.18f, 0.25f, 0.33f};
        size = Math.max(0, Math.min(2, size));
        barH = Math.round(44 * dp);
        boxW = Math.round(screenW * wf[size]);
        boxH = Math.round(screenH * hf[size]) + barH;
        this.zoom = zoom > 1 ? zoom : 2f;
        this.regionErase = regionErase;
        if (cx < 0 || cy < 0) {
            cx = screenW / 2;
            cy = Math.round(screenH * 0.4f);
        }
        lp.width = boxW;
        lp.height = boxH;
        place(cx - boxW / 2, cy - boxH / 2);
        if (!attached) {
            wm.addView(this, lp);
            attached = true;
        } else {
            wm.updateViewLayout(this, lp);
        }
        listener.onRect(rect());
        invalidate();
    }

    void close() {
        if (!attached) return;
        try {
            wm.removeView(this);
        } catch (Exception ignored) {
        }
        attached = false;
        pending.clear();
        pendingPen.clear();
        pendingColor.clear();
        pendingNo.clear();
        strokeNo = 0;
        EinkFast.set(getContext(), false);
    }

    /** The tool selected: MODE_PEN, MODE_ERASE, MODE_REGION or MODE_LASSO. */
    void setMode(int m) {
        mode = m;
        invalidate();
    }

    /** The pen in use: width in mm on the page and its color (shown in the box at that width × zoom). */
    void setPen(float mm, int argb) {
        DisplayMetrics m = getResources().getDisplayMetrics();
        penPx = mm > 0 ? mm / 25.4f * m.xdpi : 0;
        penArgb = argb;
        invalidate();
    }

    /**
     * A new page picture (PNG) for a page of pageW x pageH page pixels. Drops the drawn strokes
     * numbered up to upTo (they're in the picture now); later ones stay drawn.
     */
    void setPage(String pngPath, float pageW, float pageH, int upTo) {
        Bitmap b = BitmapFactory.decodeFile(pngPath);
        if (b == null) return;
        if (page != null) page.recycle();
        page = b;
        this.pageW = pageW > 0 ? pageW : b.getWidth();
        this.pageH = pageH > 0 ? pageH : b.getHeight();
        k = this.pageW / screenW;
        for (int i = pending.size() - 1; i >= 0; i--) {
            if (pendingNo.get(i) <= upTo) {
                pending.remove(i);
                pendingPen.remove(i);
                pendingColor.remove(i);
                pendingNo.remove(i);
            }
        }
        invalidate();
    }

    Rect rect() {
        return new Rect(lp.x, lp.y, lp.x + boxW, lp.y + boxH);
    }

    private void place(int x, int y) {
        lp.x = Math.max(0, Math.min(screenW - boxW, x));
        lp.y = Math.max(0, Math.min(screenH - boxH, y));
    }

    // ------------------------------------------------------------------ geometry

    /** The content area's centre on screen: the point the magnifier is centred on. */
    private float ccx() { return lp.x + boxW / 2f; }
    private float ccy() { return lp.y + (boxH - barH) / 2f; }

    /** View point in the content -> screen point it magnifies. */
    private float toScreenX(float vx) { return ccx() + (vx - boxW / 2f) / zoom; }
    private float toScreenY(float vy) { return ccy() + (vy - (boxH - barH) / 2f) / zoom; }
    private float toViewX(float sx) { return (sx - ccx()) * zoom + boxW / 2f; }
    private float toViewY(float sy) { return (sy - ccy()) * zoom + (boxH - barH) / 2f; }

    // Bar buttons along the bottom, left to right: move, −, zoom, +, and ✕ at the right end.
    private static final int B_MOVE = 0, B_MINUS = 1, B_ZOOM = 2, B_PLUS = 3, B_CLOSE = 4;

    private RectF button(int b) {
        float w = barH * 1.2f, top = boxH - barH;
        if (b == B_CLOSE) return new RectF(boxW - w, top, boxW, boxH);
        return new RectF(b * w, top, (b + 1) * w, boxH);
    }

    private int buttonAt(float x, float y) {
        if (y < boxH - barH) return -1;
        for (int b = B_MOVE; b <= B_CLOSE; b++) if (button(b).contains(x, y)) return b;
        return -1;
    }

    // ------------------------------------------------------------------ drawing

    @Override
    protected void onDraw(Canvas c) {
        c.drawRect(0, 0, boxW, boxH, white);
        // The magnified page.
        c.save();
        c.clipRect(0, 0, boxW, boxH - barH);
        if (page != null) {
            c.save();
            c.translate(boxW / 2f, (boxH - barH) / 2f);
            c.scale(zoom, zoom);
            c.translate(-ccx(), -ccy());
            float s = screenW / (float) page.getWidth(); // picture pixels -> screen pixels
            c.scale(s, s);
            c.drawBitmap(page, 0, 0, bmp);
            c.restore();
        } else {
            c.drawText("Loading the page…", boxW / 2f, (boxH - barH) / 2f, text);
        }
        for (int i = 0; i < pending.size(); i++) {
            float[] pen = pendingPen.get(i);
            ink.setColor(pendingColor.get(i));
            ink.setStrokeWidth(pen[0] > 0 ? Math.max(1f, pen[0] * zoom) : Math.max(1.5f * dp, 0.6f * dp * zoom));
            drawPolyline(c, pending.get(i), ink);
        }
        if (!cur.isEmpty()) {
            float[] p = new float[cur.size()];
            for (int i = 0; i < p.length; i++) p[i] = cur.get(i);
            if (strokeMode == MODE_ERASE) {
                rub.setStrokeWidth(Math.max(6 * dp, ERASE_REACH_MM / 25.4f * getResources().getDisplayMetrics().xdpi * 2 * zoom));
                drawPolyline(c, p, rub);
            } else if (strokeMode == MODE_REGION) {
                line.setStrokeWidth(2 * dp);
                line.setColor(0xFF777777);
                drawPolyline(c, p, line);
                line.setColor(0xFF000000);
                line.setStrokeWidth(1.5f * dp);
            } else if (strokeMode == MODE_LASSO) {
                drawPolyline(c, p, dash);
            } else {
                ink.setColor(penArgb);
                ink.setStrokeWidth(penPx > 0 ? Math.max(1f, penPx * zoom) : Math.max(1.5f * dp, 0.6f * dp * zoom));
                drawPolyline(c, p, ink);
            }
        }
        c.restore();
        // Bar and frame.
        c.drawLine(0, boxH - barH, boxW, boxH - barH, line);
        c.drawRoundRect(new RectF(0.75f * dp, 0.75f * dp, boxW - 0.75f * dp, boxH - 0.75f * dp), 8 * dp, 8 * dp, line);
        drawButton(c, B_MOVE, "\u2725", false);
        drawButton(c, B_MINUS, "\u2212", false);
        drawButton(c, B_ZOOM, zoomLabel(), false);
        drawButton(c, B_PLUS, "+", false);
        drawButton(c, B_CLOSE, "\u2715", false);
    }

    private String zoomLabel() {
        return (zoom == Math.floor(zoom) ? String.valueOf((int) zoom) : String.valueOf(zoom)) + "\u00D7";
    }

    private void drawButton(Canvas c, int b, String label, boolean on) {
        RectF r = button(b);
        if (on) {
            RectF in = new RectF(r.left + 4 * dp, r.top + 5 * dp, r.right - 4 * dp, r.bottom - 5 * dp);
            line.setStrokeWidth(2.5f * dp);
            c.drawRoundRect(in, 6 * dp, 6 * dp, line);
            line.setStrokeWidth(1.5f * dp);
        }
        Paint.FontMetrics fm = text.getFontMetrics();
        c.drawText(label, r.centerX(), r.centerY() - (fm.ascent + fm.descent) / 2, text);
    }

    /** A polyline of screen points, drawn magnified. */
    private void drawPolyline(Canvas c, float[] p, Paint paint) {
        if (p.length < 2) return;
        Path path = new Path();
        path.moveTo(toViewX(p[0]), toViewY(p[1]));
        for (int i = 2; i + 1 < p.length; i += 2) path.lineTo(toViewX(p[i]), toViewY(p[i + 1]));
        if (p.length == 2) path.lineTo(toViewX(p[0]) + 0.5f, toViewY(p[1]));
        c.drawPath(path, paint);
    }

    // ------------------------------------------------------------------ touch

    private int downButton = -1;
    private boolean moved = false;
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
            moved = false;
            downRawX = ev.getRawX();
            downRawY = ev.getRawY();
            downLpX = lp.x;
            downLpY = lp.y;
            if (downButton == B_MOVE) EinkFast.set(getContext(), true);
            if (downButton < 0 && y < boxH - barH && pen) {
                drawing = true;
                strokeMode = tool == MotionEvent.TOOL_TYPE_ERASER ? MODE_ERASE : mode;
                erasing = strokeMode != MODE_PEN;
                cur.clear();
                curP.clear();
                addPoint(x, y, ev.getPressure());
                EinkFast.set(getContext(), true);
                invalidate();
            }
            return true;
        }
        if (a == MotionEvent.ACTION_MOVE) {
            if (drawing) {
                for (int h = 0; h < ev.getHistorySize(); h++) addPoint(ev.getHistoricalX(h), ev.getHistoricalY(h), ev.getHistoricalPressure(h));
                addPoint(x, y, ev.getPressure());
                invalidate();
            } else if (downButton == B_MOVE) {
                int dx = Math.round(ev.getRawX() - downRawX), dy = Math.round(ev.getRawY() - downRawY);
                if (Math.abs(dx) + Math.abs(dy) > 4 * dp) moved = true;
                if (moved) {
                    place(downLpX + dx, downLpY + dy);
                    try {
                        wm.updateViewLayout(this, lp);
                    } catch (Exception ignored) {
                    }
                    invalidate();
                }
            } else if (downButton >= 0 && buttonAt(x, y) != downButton) {
                downButton = -1; // slid off the button
            }
            return true;
        }
        if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) {
            boolean up = a == MotionEvent.ACTION_UP;
            if (drawing) {
                drawing = false;
                EinkFast.set(getContext(), false);
                if (up) finishStroke();
                cur.clear();
                curP.clear();
                invalidate();
            } else if (downButton == B_MOVE) {
                EinkFast.set(getContext(), false);
                if (moved) {
                    listener.onRect(rect());
                    listener.onMoved();
                }
            } else if (up && downButton >= 0 && buttonAt(x, y) == downButton) {
                tapButton(downButton);
            }
            downButton = -1;
            return true;
        }
        return true;
    }

    private void addPoint(float vx, float vy, float pressure) {
        cur.add(toScreenX(vx));
        cur.add(toScreenY(vy));
        curP.add(pressure);
    }

    private void finishStroke() {
        int n = curP.size();
        if (n == 0) return;
        if (erasing) {
            float[] xy = new float[n * 2];
            for (int i = 0; i < n * 2; i++) xy[i] = cur.get(i) * k;
            if (strokeMode == MODE_LASSO) listener.onLasso(xy);
            else listener.onErase(xy, strokeMode == MODE_REGION);
            return;
        }
        float[] screenPts = new float[n * 2];
        float[] xyp = new float[n * 3];
        for (int i = 0; i < n; i++) {
            screenPts[2 * i] = cur.get(2 * i);
            screenPts[2 * i + 1] = cur.get(2 * i + 1);
            xyp[3 * i] = cur.get(2 * i) * k;
            xyp[3 * i + 1] = cur.get(2 * i + 1) * k;
            xyp[3 * i + 2] = curP.get(i);
        }
        pending.add(screenPts);
        pendingPen.add(new float[]{penPx});
        pendingColor.add(penArgb);
        pendingNo.add(++strokeNo);
        listener.onStroke(xyp);
    }

    private void tapButton(int b) {
        switch (b) {
            case B_MINUS: zoom = step(-1); listener.onPrefs(zoom, regionErase); break;
            case B_PLUS: zoom = step(1); listener.onPrefs(zoom, regionErase); break;
            case B_CLOSE: listener.onCloseTapped(); return;
            default: return;
        }
        invalidate();
    }

    private float step(int dir) {
        int i = 0;
        for (int j = 0; j < ZOOMS.length; j++) if (Math.abs(ZOOMS[j] - zoom) < 0.01f) i = j;
        i = Math.max(0, Math.min(ZOOMS.length - 1, i + dir));
        return ZOOMS[i];
    }
}
