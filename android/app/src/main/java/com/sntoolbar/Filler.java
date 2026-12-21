package com.sntoolbar;

import android.graphics.Bitmap;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Insert as handwriting (scan-line fill): a picture redrawn as rows of pen strokes in 3 inks
 * (black, dark gray, light gray; white is left as paper). Each row band of `step` pixels is
 * averaged, cut into runs of one shade, and runs that touch from one row to the next are joined into
 * one back-and-forth stroke, so a dark area is one stroke instead of one per row. Works at the size
 * it's put on the page (no stretching). Optional clean-up first: evens out uneven lighting, removes
 * ruled or grid lines and specks.
 */
final class Filler {
    private Filler() {}

    /** Gray levels: below B black, below D dark gray, below L light gray, else paper. */
    private static final int B = 80, D = 150, L = 205;
    /** Most points in one stroke (a long stroke is cut, and the rest starts a new one). */
    private static final int STROKE_POINTS = 1500;

    static String fill(Bitmap b, int step, boolean cleanup, int maxStrokes, int maxPoints) throws Exception {
        long t0 = System.currentTimeMillis();
        int w = b.getWidth(), h = b.getHeight();
        int[] px = new int[w * h];
        b.getPixels(px, 0, w, 0, 0, w, h);
        int[] gray = new int[w * h];
        for (int i = 0; i < px.length; i++) {
            int c = px[i];
            int a = (c >>> 24) & 255;
            int r = (c >> 16) & 255, g = (c >> 8) & 255, bl = c & 255;
            int v = (r * 299 + g * 587 + bl * 114) / 1000;
            gray[i] = (v * a + 255 * (255 - a)) / 255;
        }
        long t1 = System.currentTimeMillis();
        String clean = "off";
        if (cleanup) clean = cleanUp(gray, w, h);
        long t2 = System.currentTimeMillis();
        // Coarser rows until the strokes fit under the cap.
        List<int[]> strokes = null;
        int s = Math.max(1, step);
        int points = 0;
        for (int tries = 0; tries < 4; tries++) {
            strokes = strokesFor(gray, w, h, s);
            points = 0;
            for (int[] k : strokes) points += (k.length - 1) / 2;
            if (strokes.size() <= maxStrokes && points <= maxPoints) break;
            s = Math.round(s * 1.5f) + 1;
        }
        long t3 = System.currentTimeMillis();
        JSONArray out = new JSONArray();
        int kept = 0, keptPts = 0;
        for (int[] k : strokes) {
            if (kept >= maxStrokes || keptPts + (k.length - 1) / 2 > maxPoints) break;
            JSONArray a = new JSONArray();
            for (int v : k) a.put(v);
            out.put(a);
            kept++;
            keptPts += (k.length - 1) / 2;
        }
        JSONObject res = new JSONObject();
        res.put("w", w);
        res.put("h", h);
        res.put("step", s);
        res.put("strokes", out);
        res.put("points", keptPts);
        res.put("cut", strokes.size() - kept);
        res.put("timing", "gray " + (t1 - t0) + " ms, clean-up " + (t2 - t1) + " ms (" + clean + "), rows " + (t3 - t2) + " ms at "
                + w + "x" + h + ", row step " + s + " px");
        return res.toString();
    }

    private static int shadeOf(int v) {
        return v < B ? 0 : v < D ? 1 : v < L ? 2 : -1;
    }

    /**
     * Strokes as [shade, x, y, x, y, ...]: rows of runs, each joined to a touching run of the same
     * shade in the row below, back and forth.
     */
    private static List<int[]> strokesFor(int[] gray, int w, int h, int step) {
        int rows = (h + step - 1) / step;
        // Runs per row: x0, x1, shade (x1 inclusive).
        List<int[]>[] runs = new List[rows];
        int[] avg = new int[w];
        for (int r = 0; r < rows; r++) {
            int y0 = r * step, y1 = Math.min(h, y0 + step);
            for (int x = 0; x < w; x++) {
                int sum = 0;
                for (int y = y0; y < y1; y++) sum += gray[y * w + x];
                avg[x] = sum / (y1 - y0);
            }
            List<int[]> list = new ArrayList<>();
            int x = 0;
            while (x < w) {
                int sh = shadeOf(avg[x]);
                int e = x;
                while (e + 1 < w && shadeOf(avg[e + 1]) == sh) e++;
                if (sh >= 0) list.add(new int[] {x, e, sh, 0});
                x = e + 1;
            }
            runs[r] = list;
        }
        List<int[]> strokes = new ArrayList<>();
        int half = step / 2;
        for (int r = 0; r < rows; r++) {
            for (int[] run : runs[r]) {
                if (run[3] != 0) continue;
                run[3] = 1;
                IntList pts = new IntList();
                pts.add(run[2]);
                int y = r * step + half;
                // First run: left to right.
                pts.add(run[0]);
                pts.add(y);
                pts.add(Math.max(run[1], run[0] + 1));
                pts.add(y);
                boolean right = true; // the stroke is at the run's right end
                int[] cur = run;
                int row = r;
                while (row + 1 < rows && pts.size() < STROKE_POINTS * 2) {
                    int[] next = null;
                    int endX = right ? cur[1] : cur[0];
                    int best = Integer.MAX_VALUE;
                    for (int[] c : runs[row + 1]) {
                        if (c[3] != 0 || c[2] != cur[2]) continue;
                        if (c[1] < cur[0] || c[0] > cur[1]) continue; // no overlap
                        int d = Math.abs((right ? c[1] : c[0]) - endX);
                        if (d < best) {
                            best = d;
                            next = c;
                        }
                    }
                    if (next == null) break;
                    next[3] = 1;
                    row++;
                    int ny = row * step + half;
                    // Down inside the overlap, then the whole next run, ending at its far side.
                    if (right) {
                        int xc = Math.min(cur[1], next[1]);
                        pts.add(xc);
                        pts.add(ny);
                        if (next[1] > xc) {
                            pts.add(next[1]);
                            pts.add(ny);
                        }
                        pts.add(next[0]);
                        pts.add(ny);
                    } else {
                        int xc = Math.max(cur[0], next[0]);
                        pts.add(xc);
                        pts.add(ny);
                        if (next[0] < xc) {
                            pts.add(next[0]);
                            pts.add(ny);
                        }
                        pts.add(next[1]);
                        pts.add(ny);
                    }
                    right = !right;
                    cur = next;
                }
                strokes.add(pts.toArray());
            }
        }
        return strokes;
    }

    /**
     * Clean-up: divide by the page's own background (evens out shadows and uneven lighting), then
     * wipe ruled or grid lines (long thin lines running most of the way across) and specks.
     */
    private static String cleanUp(int[] gray, int w, int h) {
        // The paper's level over the whole picture (90% of it is darker or equal).
        int[] all = new int[256];
        for (int v : gray) all[v]++;
        int paper = 255;
        for (int i = 0, acc = 0; i < 256; i++) {
            acc += all[i];
            if (acc >= gray.length * 0.9) {
                paper = i;
                break;
            }
        }
        // Background: the brightest level in coarse cells, smoothed. Only mild shading counts as
        // background (up to 35 levels under the paper): a big gray area is content, not a shadow.
        int cell = Math.max(16, Math.max(w, h) / 40);
        int cw = (w + cell - 1) / cell, ch = (h + cell - 1) / cell;
        int[] bg = new int[cw * ch];
        for (int cy = 0; cy < ch; cy++)
            for (int cx = 0; cx < cw; cx++) {
                int[] hist = new int[256];
                int n = 0;
                for (int y = cy * cell; y < Math.min(h, (cy + 1) * cell); y++)
                    for (int x = cx * cell; x < Math.min(w, (cx + 1) * cell); x++) {
                        hist[gray[y * w + x]]++;
                        n++;
                    }
                // The level 90% of the cell is darker than or equal to: paper, even with writing on it.
                int acc = 0, v = 255;
                for (int i = 0; i < 256; i++) {
                    acc += hist[i];
                    if (acc >= n * 0.9) {
                        v = i;
                        break;
                    }
                }
                bg[cy * cw + cx] = Math.max(v, paper - 35);
            }
        int[] sm = new int[bg.length];
        for (int cy = 0; cy < ch; cy++)
            for (int cx = 0; cx < cw; cx++) {
                int sum = 0, n = 0;
                for (int dy = -1; dy <= 1; dy++)
                    for (int dx = -1; dx <= 1; dx++) {
                        int x = cx + dx, y = cy + dy;
                        if (x < 0 || y < 0 || x >= cw || y >= ch) continue;
                        sum += bg[y * cw + x];
                        n++;
                    }
                sm[cy * cw + cx] = sum / n;
            }
        for (int y = 0; y < h; y++) {
            int cy = Math.min(ch - 1, y / cell);
            for (int x = 0; x < w; x++) {
                int base = sm[cy * cw + Math.min(cw - 1, x / cell)];
                int v = gray[y * w + x] * 255 / Math.max(1, base);
                gray[y * w + x] = Math.min(255, v);
            }
        }
        // Ruled lines: rows (and columns) that are mostly gray-dark across 70% of the width, in bands
        // no thicker than 4 px.
        int lines = 0;
        boolean[] rowLine = new boolean[h];
        for (int y = 0; y < h; y++) {
            int dark = 0;
            for (int x = 0; x < w; x++) if (gray[y * w + x] < L) dark++;
            rowLine[y] = dark > w * 0.7;
        }
        for (int y = 0; y < h; ) {
            if (!rowLine[y]) {
                y++;
                continue;
            }
            int e = y;
            while (e + 1 < h && rowLine[e + 1]) e++;
            if (e - y < 4) {
                for (int yy = y; yy <= e; yy++) wipeRow(gray, w, h, yy);
                lines++;
            }
            y = e + 1;
        }
        boolean[] colLine = new boolean[w];
        for (int x = 0; x < w; x++) {
            int dark = 0;
            for (int y = 0; y < h; y++) if (gray[y * w + x] < L) dark++;
            colLine[x] = dark > h * 0.7;
        }
        for (int x = 0; x < w; ) {
            if (!colLine[x]) {
                x++;
                continue;
            }
            int e = x;
            while (e + 1 < w && colLine[e + 1]) e++;
            if (e - x < 4) {
                for (int xx = x; xx <= e; xx++)
                    for (int y = 0; y < h; y++) {
                        int l = xx >= 3 ? gray[y * w + xx - 3] : 255, r = xx + 3 < w ? gray[y * w + xx + 3] : 255;
                        gray[y * w + xx] = l < L && r < L ? Math.max(l, r) : 255;
                    }
                lines++;
            }
            x = e + 1;
        }
        // Specks: a dark pixel with fewer than 2 dark neighbors becomes paper.
        int specks = 0;
        byte[] dark = new byte[w * h];
        for (int i = 0; i < gray.length; i++) dark[i] = (byte) (gray[i] < L ? 1 : 0);
        for (int y = 1; y < h - 1; y++)
            for (int x = 1; x < w - 1; x++) {
                int i = y * w + x;
                if (dark[i] == 0) continue;
                int n = dark[i - 1] + dark[i + 1] + dark[i - w] + dark[i + w] + dark[i - w - 1] + dark[i - w + 1] + dark[i + w - 1] + dark[i + w + 1];
                if (n < 2) {
                    gray[i] = 255;
                    specks++;
                }
            }
        return lines + " lines, " + specks + " specks removed";
    }

    /** Paper along row y, except where writing crosses it (dark just above and below). */
    private static void wipeRow(int[] gray, int w, int h, int y) {
        for (int x = 0; x < w; x++) {
            int up = y >= 3 ? gray[(y - 3) * w + x] : 255, down = y + 3 < h ? gray[(y + 3) * w + x] : 255;
            // Inside a shape or writing the line crosses: take on what's around it instead of paper.
            gray[y * w + x] = up < L && down < L ? Math.max(up, down) : 255;
        }
    }

    private static final class IntList {
        private int[] a = new int[64];
        private int n = 0;

        void add(int v) {
            if (n == a.length) a = java.util.Arrays.copyOf(a, n * 2);
            a[n++] = v;
        }

        int size() {
            return n;
        }

        int[] toArray() {
            return java.util.Arrays.copyOf(a, n);
        }
    }
}
