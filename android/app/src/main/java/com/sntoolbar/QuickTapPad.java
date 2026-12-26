package com.sntoolbar;

import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.os.Handler;
import android.view.MotionEvent;

import java.util.ArrayList;
import java.util.List;

/**
 * Quick Tap: a round space that reads pen taps, or a symbol of one or more lines. It gathers what the pen
 * does until a pause and hands it over; JS (src/quicktap.ts) tells what it is, does it, and calls done(),
 * which clears the space. Used by the toolbar's button and by the Try it circle in Settings.
 *
 * Only taps so far: another counts with them within TAP time (touch to touch), and the highest number of
 * taps that does something is read at once. With a line in it: read once the pen has been up for PAUSE.
 */
final class QuickTapPad {
    interface Host {
        void redraw();
        /** taps: how many, or 0 for a symbol. strokes: [x, y, x, y, ...] each, in hundredths of a millimeter. */
        void read(int id, int taps, List<int[]> strokes);
    }

    // Set from Settings > Quick Tap (JS): ms, ms, and the most taps that do something (0: none do).
    static volatile int tapMs = 300, pauseMs = 500, topTaps = 0;

    private static final long TAP_LONGEST = 400; // a longer touch isn't a tap
    private static final float TAP_STILL_MM = 1f; // nor one that moves more than this
    private static final long LATE = 40;          // a touch can be told of this much after it happened
    private static final long ANSWER_MS = 1500;   // no answer from JS: clear anyway
    private static final long ASK_MS = 800;       // how long the "?" shows

    private static final class Line {
        float[] p = new float[64];
        int n = 0;
        long began;
        float far = 0; // the farthest it got from where it began
        boolean tap = false;

        void add(float x, float y) {
            if (n > 0 && Math.hypot(x - p[n - 2], y - p[n - 1]) < 0.5) return;
            if (n + 2 > p.length) p = java.util.Arrays.copyOf(p, p.length * 2);
            p[n++] = x;
            p[n++] = y;
            far = Math.max(far, (float) Math.hypot(x - p[0], y - p[1]));
        }
    }

    private final Handler main;
    private final Host host;
    private final float pxPerMm;
    private final List<Line> lines = new ArrayList<>();
    private Line now;          // the one being drawn
    private long liftedAt;
    private boolean sent = false; // handed over, waiting for JS
    private boolean asking = false; // showing "?"
    private int id = 0;
    private final Runnable finish = this::finish;
    private final Runnable clear = this::clear;

    QuickTapPad(Handler main, float pxPerMm, Host host) {
        this.main = main;
        this.pxPerMm = pxPerMm;
        this.host = host;
    }

    boolean touching() {
        return now != null;
    }

    boolean idle() {
        return lines.isEmpty() && !asking;
    }

    /** The pen's touch on it, from the middle of the circle, with the points in between. */
    void touch(MotionEvent ev, float cx, float cy) {
        switch (ev.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                down(ev.getX() - cx, ev.getY() - cy, ev.getEventTime());
                break;
            case MotionEvent.ACTION_MOVE:
                for (int h = 0; h < ev.getHistorySize(); h++) move(ev.getHistoricalX(h) - cx, ev.getHistoricalY(h) - cy);
                move(ev.getX() - cx, ev.getY() - cy);
                break;
            case MotionEvent.ACTION_UP:
                up(ev.getX() - cx, ev.getY() - cy, ev.getEventTime());
                break;
            case MotionEvent.ACTION_CANCEL:
                clear();
                break;
            default:
        }
    }

    void down(float x, float y, long t) {
        main.removeCallbacks(finish);
        if (!lines.isEmpty() && !sent) {
            // The pause was over, only not told yet: what was there is finished on its own.
            boolean over = onlyTaps() ? t - lines.get(lines.size() - 1).began > tapMs : t - liftedAt > pauseMs;
            if (over) finish();
        }
        if (sent || asking) clear();
        now = new Line();
        now.began = t;
        now.add(x, y);
        lines.add(now);
        host.redraw();
    }

    void move(float x, float y) {
        if (now == null) return;
        now.add(x, y);
        host.redraw();
    }

    void up(float x, float y, long t) {
        if (now == null) return;
        now.add(x, y);
        now.tap = t - now.began < TAP_LONGEST && now.far < TAP_STILL_MM * pxPerMm;
        liftedAt = t;
        long began = now.began;
        now = null;
        host.redraw();
        main.removeCallbacks(finish);
        if (!onlyTaps()) main.postDelayed(finish, pauseMs + LATE);
        else if (topTaps > 0 && lines.size() >= topTaps) finish();
        else main.postDelayed(finish, Math.max(0, began + tapMs - t) + LATE);
    }

    private boolean onlyTaps() {
        for (Line l : lines) if (l != now && !l.tap) return false;
        return true;
    }

    private void finish() {
        main.removeCallbacks(finish);
        if (lines.isEmpty() || sent || now != null) return;
        sent = true;
        id++;
        List<int[]> out = new ArrayList<>();
        for (Line l : lines) {
            int[] s = new int[l.n];
            for (int i = 0; i < l.n; i++) s[i] = Math.round(l.p[i] * 100 / pxPerMm);
            out.add(s);
        }
        main.postDelayed(clear, ANSWER_MS);
        host.read(id, onlyTaps() ? lines.size() : 0, out);
    }

    /** JS has read it. known: it was something (else a "?" shows for a moment). */
    void done(int which, boolean known) {
        if (which != id || !sent) return; // written in again since
        clear();
        if (known) return;
        asking = true;
        main.postDelayed(clear, ASK_MS);
        host.redraw();
    }

    void clear() {
        main.removeCallbacks(finish);
        main.removeCallbacks(clear);
        lines.clear();
        now = null;
        sent = false;
        asking = false;
        host.redraw();
    }

    /** What's in it, inside the circle of radius r. line, text: black paints. */
    void draw(Canvas canvas, float cx, float cy, float r, float width, Paint line, Paint text) {
        if (asking) {
            Paint t = new Paint(text);
            t.setTextSize(r);
            Paint.FontMetrics fm = t.getFontMetrics();
            canvas.drawText("?", cx, cy - (fm.ascent + fm.descent) / 2, t);
            return;
        }
        if (lines.isEmpty()) return;
        canvas.save();
        Path circle = new Path();
        circle.addCircle(cx, cy, r, Path.Direction.CW);
        canvas.clipPath(circle);
        float was = line.getStrokeWidth();
        line.setStrokeWidth(width);
        for (Line l : lines) {
            Path p = new Path();
            p.moveTo(cx + l.p[0], cy + l.p[1]);
            p.lineTo(cx + l.p[0] + 0.1f, cy + l.p[1]); // a tap shows as a dot
            for (int i = 2; i + 1 < l.n; i += 2) p.lineTo(cx + l.p[i], cy + l.p[i + 1]);
            canvas.drawPath(p, line);
        }
        line.setStrokeWidth(was);
        canvas.restore();
    }
}
