package com.sntoolbar;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.RectF;
import android.os.Build;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;

/**
 * Insert's page chooser (a PDF, a note, or just a picture): a full-screen panel with a preview of one page.
 * - Swipe the preview left / right (finger or pen) for the next / previous page; − and + too.
 * - A scroll bar along the bottom: drag it to any page (the number follows; the picture is made
 *   when you let go).
 * - Go to page: a number keypad of its own (the window can't bring up the system keyboard).
 * - Insert (as a picture), or for a note: Insert as picture / Insert as handwriting. Cancel.
 * The pictures come from JS (it asks for a page, JS makes its picture and sends the path back).
 */
@SuppressLint("ViewConstructor")
final class PagePickerWindow extends View {

    interface Listener {
        /** Show page (0-based): make its picture and call setPicture. */
        void onWantPage(int page);
        /** Insert this page; handwriting: copy its items instead of a picture (notes only). */
        void onPick(int page, boolean handwriting);
        void onCancel();
    }

    private final Listener listener;
    private final WindowManager wm;
    private final WindowManager.LayoutParams lp;
    private final float dp;
    private boolean attached = false;
    private String title = "";
    private int page = 0, count = 1;
    private boolean inkToo = false;
    private Bitmap picture;
    private boolean loading = true;
    private final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG), line = new Paint(Paint.ANTI_ALIAS_FLAG),
            fill = new Paint(Paint.ANTI_ALIAS_FLAG), bmp = new Paint(Paint.FILTER_BITMAP_FLAG);

    // Go to page keypad
    private boolean keypad = false;
    private String typed = "";

    PagePickerWindow(Context ctx, Listener listener) {
        super(ctx);
        this.listener = listener;
        wm = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
        DisplayMetrics m = ctx.getResources().getDisplayMetrics();
        dp = m.density;
        text.setColor(0xFF000000);
        text.setTextAlign(Paint.Align.CENTER);
        text.setTextSize(20 * dp);
        line.setColor(0xFF000000);
        line.setStyle(Paint.Style.STROKE);
        line.setStrokeWidth(1.5f * dp);
        fill.setStyle(Paint.Style.FILL);
        int type = Build.VERSION.SDK_INT >= 26
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;
        lp = new WindowManager.LayoutParams(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.OPAQUE);
        lp.gravity = Gravity.TOP | Gravity.START;
        setBackgroundColor(0xFFFFFFFF);
    }

    boolean isOpen() {
        return attached;
    }

    void open(String title, int count, int startPage, boolean inkToo) {
        this.title = title;
        this.count = Math.max(1, count);
        this.inkToo = inkToo;
        this.page = Math.max(0, Math.min(this.count - 1, startPage));
        keypad = false;
        typed = "";
        setPictureBitmap(null);
        if (!attached) {
            wm.addView(this, lp);
            attached = true;
        }
        invalidate();
        listener.onWantPage(page);
    }

    void close() {
        if (!attached) return;
        try {
            wm.removeView(this);
        } catch (Exception ignored) {
        }
        attached = false;
        setPictureBitmap(null);
    }

    /** The picture of page p (ignored if another page is showing by now). */
    void setPicture(int p, String path) {
        if (p != page) return;
        setPictureBitmap(path == null || path.isEmpty() ? null : BitmapFactory.decodeFile(path));
        loading = false;
        invalidate();
    }

    private void setPictureBitmap(Bitmap b) {
        if (picture != null) picture.recycle();
        picture = b;
        loading = true;
    }

    private void goTo(int p) {
        p = Math.max(0, Math.min(count - 1, p));
        if (p == page && picture != null) return;
        page = p;
        setPictureBitmap(null);
        invalidate();
        listener.onWantPage(page);
    }

    // ------------------------------------------------------------------ layout

    private float barH() {
        return 72 * dp;
    }

    private float sliderH() {
        return 60 * dp;
    }

    private String[] labels() {
        String pg = "Page " + (page + 1) + " of " + count;
        return inkToo
                ? new String[]{"\u2212", pg, "+", "Go to page", "Insert as\npicture", "Insert as\nhandwriting", "Cancel"}
                : new String[]{"\u2212", pg, "+", "Go to page", "Insert", "Cancel"};
    }

    private RectF cell(int i, int n) {
        float w = getWidth() / (float) n, top = getHeight() - barH();
        return new RectF(i * w, top, (i + 1) * w, getHeight());
    }

    /** The scroll bar's track (left and right ends, and its center line). */
    private RectF track() {
        float y = getHeight() - barH() - sliderH() / 2;
        return new RectF(48 * dp, y, getWidth() - 48 * dp, y);
    }

    private RectF previewArea() {
        float top = 60 * dp, bottom = getHeight() - barH() - sliderH() - (inkToo ? 30 * dp : 8 * dp);
        return new RectF(24 * dp, top, getWidth() - 24 * dp, bottom);
    }

    private float thumbX(int p) {
        RectF t = track();
        return count <= 1 ? t.left : t.left + (t.right - t.left) * p / (float) (count - 1);
    }

    private int pageAtX(float x) {
        RectF t = track();
        if (count <= 1) return 0;
        float f = (x - t.left) / (t.right - t.left);
        return Math.max(0, Math.min(count - 1, Math.round(f * (count - 1))));
    }

    // Keypad: a box in the middle, 4 rows of 3 keys plus the display.
    private RectF keypadBox() {
        float kw = 110 * dp, kh = 80 * dp, w = kw * 3, h = kh * 5;
        float l = (getWidth() - w) / 2, t = (getHeight() - h) / 2;
        return new RectF(l, t, l + w, t + h);
    }

    private static final String[] KEYS = {"1", "2", "3", "4", "5", "6", "7", "8", "9", "\u232B", "0", "Go"};

    private RectF key(int i) {
        RectF b = keypadBox();
        float kw = b.width() / 3, kh = b.height() / 5;
        int r = i / 3 + 1, c = i % 3;
        return new RectF(b.left + c * kw, b.top + r * kh, b.left + (c + 1) * kw, b.top + (r + 1) * kh);
    }

    // ------------------------------------------------------------------ drawing

    private void drawCentered(Canvas c, String s, float cx, float cy) {
        String[] rows = s.split("\n");
        Paint.FontMetrics fm = text.getFontMetrics();
        float lh = fm.descent - fm.ascent;
        float y0 = cy - lh * (rows.length - 1) / 2f - (fm.ascent + fm.descent) / 2;
        for (int i = 0; i < rows.length; i++) c.drawText(rows[i], cx, y0 + i * lh, text);
    }

    @Override
    protected void onDraw(Canvas c) {
        float w = getWidth(), h = getHeight(), bar = barH();
        text.setTextSize(20 * dp);
        c.drawText(title, w / 2, 40 * dp, text);
        RectF area = previewArea();
        if (picture != null) {
            float s = Math.min(area.width() / picture.getWidth(), area.height() / picture.getHeight());
            float pw = picture.getWidth() * s, ph = picture.getHeight() * s;
            RectF dst = new RectF(area.centerX() - pw / 2, area.centerY() - ph / 2, area.centerX() + pw / 2, area.centerY() + ph / 2);
            c.drawBitmap(picture, null, dst, bmp);
            c.drawRect(dst, line);
        } else {
            c.drawText(loading ? "Loading page " + (page + 1) + "…" : "This page couldn't be shown.", w / 2, area.centerY(), text);
        }
        if (inkToo) {
            text.setTextSize(14 * dp);
            c.drawText("As handwriting: the page's items are copied, editable, without its background. NOTE's undo can't remove them.",
                    w / 2, area.bottom + 22 * dp, text);
        }
        // Scroll bar
        RectF t = track();
        c.drawLine(t.left, t.top, t.right, t.top, line);
        float tx = thumbX(page);
        fill.setColor(0xFF000000);
        c.drawCircle(tx, t.top, 14 * dp, fill);
        // Bottom row
        c.drawLine(0, h - bar, w, h - bar, line);
        String[] labels = labels();
        for (int i = 0; i < labels.length; i++) {
            RectF r = cell(i, labels.length);
            text.setTextSize((i == 0 || i == 2 ? 30 : 16) * dp);
            drawCentered(c, labels[i], r.centerX(), r.centerY());
            boolean insert = inkToo ? (i == 4 || i == 5) : i == 4;
            if (insert || i == 3) c.drawRoundRect(new RectF(r.left + 8 * dp, r.top + 8 * dp, r.right - 8 * dp, r.bottom - 8 * dp), 10 * dp, 10 * dp, line);
        }
        if (keypad) drawKeypad(c);
    }

    private void drawKeypad(Canvas c) {
        RectF b = keypadBox();
        fill.setColor(0xFFFFFFFF);
        RectF outer = new RectF(b.left - 16 * dp, b.top - 16 * dp, b.right + 16 * dp, b.bottom + 70 * dp);
        c.drawRoundRect(outer, 14 * dp, 14 * dp, fill);
        c.drawRoundRect(outer, 14 * dp, 14 * dp, line);
        text.setTextSize(22 * dp);
        float kh = b.height() / 5;
        drawCentered(c, "Go to page: " + (typed.isEmpty() ? "_" : typed) + "  (1–" + count + ")", b.centerX(), b.top + kh / 2);
        for (int i = 0; i < KEYS.length; i++) {
            RectF k = key(i);
            c.drawRoundRect(new RectF(k.left + 6 * dp, k.top + 6 * dp, k.right - 6 * dp, k.bottom - 6 * dp), 10 * dp, 10 * dp, line);
            text.setTextSize(26 * dp);
            drawCentered(c, KEYS[i], k.centerX(), k.centerY());
        }
        text.setTextSize(18 * dp);
        drawCentered(c, "Cancel", b.centerX(), b.bottom + 36 * dp);
    }

    // ------------------------------------------------------------------ touch

    private int downCell = -1;
    private float downX, downY;
    private boolean sliding = false;
    private boolean onPreview = false;

    @SuppressLint("ClickableViewAccessibility")
    @Override
    public boolean onTouchEvent(MotionEvent ev) {
        OwnTouches.note(ev);
        if (ev.getToolType(0) == MotionEvent.TOOL_TYPE_ERASER) return true;
        int a = ev.getActionMasked();
        float x = ev.getX(), y = ev.getY();
        if (keypad) {
            if (a == MotionEvent.ACTION_UP) keypadTap(x, y);
            return true;
        }
        String[] labels = labels();
        int at = -1;
        for (int i = 0; i < labels.length; i++) if (cell(i, labels.length).contains(x, y)) at = i;
        RectF t = track();
        switch (a) {
            case MotionEvent.ACTION_DOWN:
                downCell = at;
                downX = x;
                downY = y;
                sliding = at < 0 && Math.abs(y - t.top) < sliderH() / 2 && x > t.left - 30 * dp && x < t.right + 30 * dp;
                onPreview = at < 0 && !sliding && previewArea().contains(x, y);
                if (sliding) slideTo(x, false);
                break;
            case MotionEvent.ACTION_MOVE:
                if (sliding) slideTo(x, false);
                break;
            case MotionEvent.ACTION_UP:
                if (sliding) {
                    sliding = false;
                    slideTo(x, true);
                } else if (onPreview) {
                    float dx = x - downX, dy = y - downY;
                    if (Math.abs(dx) > 60 * dp && Math.abs(dx) > Math.abs(dy) * 1.5f) goTo(page + (dx < 0 ? 1 : -1));
                } else if (at >= 0 && at == downCell) tap(at);
                downCell = -1;
                onPreview = false;
                break;
            case MotionEvent.ACTION_CANCEL:
                downCell = -1;
                sliding = false;
                onPreview = false;
                break;
        }
        return true; // the panel takes every touch
    }

    /** Scroll bar: the number follows while dragging; the picture is made on release. */
    private void slideTo(float x, boolean release) {
        int p = pageAtX(x);
        if (!release) {
            if (p != page) {
                page = p;
                setPictureBitmap(null);
                invalidate();
            }
            return;
        }
        page = -1; // force a reload of the chosen page
        goTo(p);
    }

    private void tap(int i) {
        if (i == 0 || i == 2) {
            goTo(page + (i == 0 ? -1 : 1));
        } else if (i == 3) {
            keypad = true;
            typed = "";
            invalidate();
        } else if (inkToo) {
            if (i == 4) listener.onPick(page, false);
            else if (i == 5) listener.onPick(page, true);
            else if (i == 6) listener.onCancel();
        } else {
            if (i == 4) listener.onPick(page, false);
            else if (i == 5) listener.onCancel();
        }
    }

    private void keypadTap(float x, float y) {
        RectF b = keypadBox();
        if (y > b.bottom && y < b.bottom + 70 * dp && x > b.left && x < b.right) { // Cancel
            keypad = false;
            invalidate();
            return;
        }
        if (!new RectF(b.left - 16 * dp, b.top - 16 * dp, b.right + 16 * dp, b.bottom + 70 * dp).contains(x, y)) {
            keypad = false; // a tap outside closes it
            invalidate();
            return;
        }
        for (int i = 0; i < KEYS.length; i++) {
            if (!key(i).contains(x, y)) continue;
            String k = KEYS[i];
            if (k.equals("Go")) {
                keypad = false;
                if (!typed.isEmpty()) {
                    int p;
                    try {
                        p = Integer.parseInt(typed) - 1;
                    } catch (NumberFormatException e) {
                        p = page;
                    }
                    goTo(p);
                }
                invalidate();
            } else if (k.equals("\u232B")) {
                if (!typed.isEmpty()) typed = typed.substring(0, typed.length() - 1);
                invalidate();
            } else if (typed.length() < 5) {
                typed = typed + k;
                invalidate();
            }
            return;
        }
    }
}
