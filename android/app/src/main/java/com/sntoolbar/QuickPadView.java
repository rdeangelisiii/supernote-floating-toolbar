package com.sntoolbar;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.os.Handler;
import android.os.Looper;
import android.view.MotionEvent;
import android.view.View;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.ReactContext;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;

import org.json.JSONArray;

import java.util.ArrayList;
import java.util.List;

/**
 * Settings > Quick Tap: a box to draw a symbol in ("draw"), a saved symbol's picture ("show"), or the
 * button itself to try, at its real size ("try", the same QuickTapPad as on the toolbar). What's drawn
 * goes to JS as "ftQuickPad": {name, strokes} after each line, or {name, id, taps, strokes} once it's read.
 */
@SuppressLint("ViewConstructor")
public class QuickPadView extends View {
    static QuickPadView trying; // the Try it circle on screen, for the answer

    private final Handler main = new Handler(Looper.getMainLooper());
    private final float dp;
    private final Paint line = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final QuickTapPad pad;
    private final List<float[]> lines = new ArrayList<>(); // draw and show: [x, y, ...], any size
    private float[] now;
    private int count;
    private String mode = "draw", name = "";
    private final Runnable fastOff = () -> EinkFast.set(getContext(), false);

    public QuickPadView(Context ctx) {
        super(ctx);
        dp = getResources().getDisplayMetrics().density;
        line.setStyle(Paint.Style.STROKE);
        line.setStrokeCap(Paint.Cap.ROUND);
        line.setStrokeJoin(Paint.Join.ROUND);
        line.setColor(0xFF000000);
        line.setStrokeWidth(2 * dp);
        ring.setStyle(Paint.Style.STROKE);
        ring.setColor(0xFF000000);
        ring.setStrokeWidth(1.2f * dp);
        ring.setPathEffect(new DashPathEffect(new float[]{4 * dp, 3 * dp}, 0));
        text.setColor(0xFF000000);
        text.setTextAlign(Paint.Align.CENTER);
        pad = new QuickTapPad(main, dp * 160 / 25.4f, new QuickTapPad.Host() {
            @Override
            public void redraw() {
                invalidate();
            }

            @Override
            public void read(int id, int taps, List<int[]> strokes) {
                WritableMap m = Arguments.createMap();
                m.putString("name", name);
                m.putInt("id", id);
                m.putInt("taps", taps);
                m.putString("strokes", json(strokes));
                send(m);
            }
        });
    }

    void setMode(String m) {
        mode = m == null ? "draw" : m;
        if ("try".equals(mode)) trying = this;
        invalidate();
    }

    void setName(String n) {
        name = n == null ? "" : n;
    }

    /** The lines to show, as JSON ([[x, y, ...], ...]). What's being drawn isn't replaced meanwhile. */
    void setStrokes(String s) {
        if (now != null) return;
        lines.clear();
        try {
            JSONArray a = new JSONArray(s == null || s.isEmpty() ? "[]" : s);
            for (int i = 0; i < a.length(); i++) {
                JSONArray l = a.getJSONArray(i);
                float[] p = new float[l.length()];
                for (int k = 0; k < p.length; k++) p[k] = (float) l.getDouble(k);
                lines.add(p);
            }
        } catch (Exception ignored) {
        }
        invalidate();
    }

    void answered(int id, boolean known) {
        pad.done(id, known);
    }

    static String json(List<int[]> strokes) {
        StringBuilder b = new StringBuilder("[");
        for (int[] s : strokes) {
            if (b.length() > 1) b.append(',');
            b.append(java.util.Arrays.toString(s).replace(" ", ""));
        }
        return b.append(']').toString();
    }

    private void send(WritableMap m) {
        ((ReactContext) getContext()).getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class).emit("ftQuickPad", m);
    }

    /** Hundredths of a millimeter to pixels: what "draw" sends and gets back. */
    private float unit() {
        return dp * 160 / 2540f;
    }

    @Override
    protected void onDraw(Canvas canvas) {
        float w = getWidth(), h = getHeight();
        if ("try".equals(mode)) {
            float r = Math.min(w, h) / 2 - dp;
            canvas.drawCircle(w / 2, h / 2, r, ring);
            pad.draw(canvas, w / 2, h / 2, r, 2 * dp, line, text);
            return;
        }
        float k = unit(), ox = 0, oy = 0;
        if ("show".equals(mode)) {
            // As big as fits, in the middle.
            float x0 = 1e9f, y0 = 1e9f, x1 = -1e9f, y1 = -1e9f;
            for (float[] l : lines) {
                for (int i = 0; i + 1 < l.length; i += 2) {
                    x0 = Math.min(x0, l[i]);
                    x1 = Math.max(x1, l[i]);
                    y0 = Math.min(y0, l[i + 1]);
                    y1 = Math.max(y1, l[i + 1]);
                }
            }
            k = (Math.min(w, h) - 12 * dp) / Math.max(1, Math.max(x1 - x0, y1 - y0));
            ox = w / 2 - (x0 + x1) / 2 * k;
            oy = h / 2 - (y0 + y1) / 2 * k;
        }
        for (float[] l : lines) drawLine(canvas, l, l.length, k, ox, oy);
        if (now != null) drawLine(canvas, now, count, k, 0, 0);
    }

    private void drawLine(Canvas canvas, float[] l, int n, float k, float ox, float oy) {
        if (n < 2) return;
        Path p = new Path();
        p.moveTo(l[0] * k + ox, l[1] * k + oy);
        p.lineTo(l[0] * k + ox + 0.1f, l[1] * k + oy);
        for (int i = 2; i + 1 < n; i += 2) p.lineTo(l[i] * k + ox, l[i + 1] * k + oy);
        canvas.drawPath(p, line);
    }

    private void add(float x, float y) {
        float k = unit();
        if (count + 2 > now.length) now = java.util.Arrays.copyOf(now, now.length * 2);
        now[count++] = x / k;
        now[count++] = y / k;
    }

    @SuppressLint("ClickableViewAccessibility")
    @Override
    public boolean onTouchEvent(MotionEvent ev) {
        if ("show".equals(mode)) return false;
        int a = ev.getActionMasked();
        boolean pen = ev.getToolType(0) == MotionEvent.TOOL_TYPE_STYLUS;
        if (a == MotionEvent.ACTION_DOWN) {
            if (!pen) return false; // a finger scrolls the page
            if (getParent() != null) getParent().requestDisallowInterceptTouchEvent(true); // no scrolling
            requestUnbufferedDispatch(ev);
            main.removeCallbacks(fastOff);
            EinkFast.set(getContext(), true);
        } else if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) {
            main.removeCallbacks(fastOff);
            main.postDelayed(fastOff, 1500);
        }
        if ("try".equals(mode)) {
            pad.touch(ev, getWidth() / 2f, getHeight() / 2f);
            return true;
        }
        if (a == MotionEvent.ACTION_DOWN) {
            now = new float[64];
            count = 0;
            add(ev.getX(), ev.getY());
        } else if (now != null && (a == MotionEvent.ACTION_MOVE || a == MotionEvent.ACTION_UP)) {
            for (int h = 0; h < ev.getHistorySize(); h++) add(ev.getHistoricalX(h), ev.getHistoricalY(h));
            add(ev.getX(), ev.getY());
            if (a == MotionEvent.ACTION_UP) {
                lines.add(java.util.Arrays.copyOf(now, count));
                now = null;
                List<int[]> out = new ArrayList<>();
                for (float[] l : lines) {
                    int[] s = new int[l.length];
                    for (int i = 0; i < s.length; i++) s[i] = Math.round(l[i]);
                    out.add(s);
                }
                WritableMap m = Arguments.createMap();
                m.putString("name", name);
                m.putString("strokes", json(out));
                send(m);
            }
        } else if (a == MotionEvent.ACTION_CANCEL) {
            now = null;
        }
        invalidate();
        return true;
    }

    @Override
    protected void onDetachedFromWindow() {
        super.onDetachedFromWindow();
        pad.clear();
        if (trying == this) trying = null;
        main.removeCallbacks(fastOff);
        EinkFast.set(getContext(), false);
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        if ("try".equals(mode)) trying = this;
    }
}
