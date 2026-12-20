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
 * Insert's page chooser (a PDF or a note): a full-screen panel with a preview of one page,
 * − and + to change the page, Insert and Cancel. The pictures come from JS (it asks for a page,
 * JS makes its picture and sends the path back).
 */
@SuppressLint("ViewConstructor")
final class PagePickerWindow extends View {

    interface Listener {
        /** Show page (0-based): make its picture and call setPicture. */
        void onWantPage(int page);
        /** Insert this page. */
        void onPick(int page);
        void onCancel();
    }

    private final Listener listener;
    private final WindowManager wm;
    private final WindowManager.LayoutParams lp;
    private final float dp;
    private boolean attached = false;
    private String title = "";
    private int page = 0, count = 1;
    private Bitmap picture;
    private boolean loading = true;
    private final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG), line = new Paint(Paint.ANTI_ALIAS_FLAG),
            bmp = new Paint(Paint.FILTER_BITMAP_FLAG);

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

    void open(String title, int count, int startPage) {
        this.title = title;
        this.count = Math.max(1, count);
        this.page = Math.max(0, Math.min(this.count - 1, startPage));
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

    private float barH() {
        return 64 * dp;
    }

    // Bottom row: −, page label, +, Insert, Cancel (equal fifths).
    private RectF cell(int i) {
        float w = getWidth() / 5f, top = getHeight() - barH();
        return new RectF(i * w, top, (i + 1) * w, getHeight());
    }

    @Override
    protected void onDraw(Canvas c) {
        float w = getWidth(), h = getHeight(), bar = barH();
        text.setTextSize(20 * dp);
        c.drawText(title, w / 2, 40 * dp, text);
        RectF area = new RectF(24 * dp, 60 * dp, w - 24 * dp, h - bar - 16 * dp);
        if (picture != null) {
            float s = Math.min(area.width() / picture.getWidth(), area.height() / picture.getHeight());
            float pw = picture.getWidth() * s, ph = picture.getHeight() * s;
            RectF dst = new RectF(area.centerX() - pw / 2, area.centerY() - ph / 2, area.centerX() + pw / 2, area.centerY() + ph / 2);
            c.drawBitmap(picture, null, dst, bmp);
            c.drawRect(dst, line);
        } else {
            c.drawText(loading ? "Loading the page…" : "This page couldn't be shown.", w / 2, area.centerY(), text);
        }
        c.drawLine(0, h - bar, w, h - bar, line);
        String[] labels = {"\u2212", "Page " + (page + 1) + " of " + count, "+", "Insert", "Cancel"};
        Paint.FontMetrics fm = text.getFontMetrics();
        for (int i = 0; i < 5; i++) {
            RectF r = cell(i);
            text.setTextSize((i == 0 || i == 2 ? 30 : 18) * dp);
            fm = text.getFontMetrics();
            c.drawText(labels[i], r.centerX(), r.centerY() - (fm.ascent + fm.descent) / 2, text);
            if (i == 3) c.drawRoundRect(new RectF(r.left + 10 * dp, r.top + 10 * dp, r.right - 10 * dp, r.bottom - 10 * dp), 10 * dp, 10 * dp, line);
        }
    }

    private int downCell = -1;

    @SuppressLint("ClickableViewAccessibility")
    @Override
    public boolean onTouchEvent(MotionEvent ev) {
        int a = ev.getActionMasked();
        int at = -1;
        for (int i = 0; i < 5; i++) if (cell(i).contains(ev.getX(), ev.getY())) at = i;
        if (a == MotionEvent.ACTION_DOWN) downCell = at;
        else if (a == MotionEvent.ACTION_UP) {
            if (at >= 0 && at == downCell) tap(at);
            downCell = -1;
        } else if (a == MotionEvent.ACTION_CANCEL) downCell = -1;
        return true; // the panel takes every touch
    }

    private void tap(int i) {
        if (i == 0 || i == 2) {
            int next = Math.max(0, Math.min(count - 1, page + (i == 0 ? -1 : 1)));
            if (next == page) return;
            page = next;
            setPictureBitmap(null);
            invalidate();
            listener.onWantPage(page);
        } else if (i == 3) {
            listener.onPick(page);
        } else if (i == 4) {
            listener.onCancel();
        }
    }
}
