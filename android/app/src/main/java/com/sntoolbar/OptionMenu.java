package com.sntoolbar;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.MotionEvent;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The small options panel that opens beside the toolbar on a second tap.
 * Built from a JSON list sent by JS:
 *   {type:"header", label, note?}
 *   {type:"item", id, label, checked?, enabled?}
 *   {type:"row", options:[{id, label, checked?}]}   (chips side by side)
 *   {type:"note", label}                            (small gray text)
 *   {type:"stroke", mm, color, minusId, plusId}     (wavy line at the pen's width, with - and +)
 *   {type:"favs", options:[{id, empty:true} | {id, deleteId, label, penType, penColor, mm, checked?}]}
 *   {type:"fixed", key}                             (this panel never shrinks while it is updated)
 *   {type:"close", id}                              (a close circle half over the top-right corner)
 *   {type:"check", id, label, checked}              (a small check box with a label)
 *   {type:"keepOpen"}                               (touches outside don't close this panel)
 *   {type:"grip"}                                   (a bar along the top that drags the panel)
 */
@SuppressLint("ViewConstructor")
final class OptionMenu extends LinearLayout {

    interface Listener {
        void onOption(String id);
        /** A touch outside the panel, in panel coordinates (0,0 if the system hides them). */
        void onOutsideTouch(float x, float y);
        /** The pen is hovering over (or touching) the panel, or has left it. */
        void onPenNear(boolean near);
        /** The grip is being dragged: phase 0 down, 1 move, 2 up; dx/dy since the down, on screen. */
        void onDrag(int phase, float dx, float dy);
    }

    private final float dp;
    private final Listener listener;
    private final PenNearTracker pen;
    private final float scale;

    OptionMenu(Context ctx, float scale, String json, Listener listener) {
        super(ctx);
        this.listener = listener;
        this.scale = scale;
        pen = new PenNearTracker(new android.os.Handler(android.os.Looper.getMainLooper()), listener::onPenNear);
        dp = ctx.getResources().getDisplayMetrics().density;
        setOrientation(VERTICAL);
        setClipChildren(false);
        setClipToPadding(false);
        int p = px(10 * scale);
        setPadding(p, p, p, p);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xFFFFFFFF);
        bg.setStroke(px(1.5f), 0xFF000000);
        bg.setCornerRadius(px(10 * scale));
        setBackground(bg);
        panelBg = bg;
        setEntries(json);
    }

    // Close circle (pen panel): half over the panel's top-right corner. The window grows by its
    // radius at the top and right; that edge is see-through.
    private final GradientDrawable panelBg;
    private String closeId;

    private float closeR() {
        return 13 * dp * scale;
    }

    private void applyClose(String id) {
        closeId = id;
        int r = Math.round(closeR());
        int p = px(10 * scale);
        setBackground(new android.graphics.drawable.InsetDrawable(panelBg, 0, r, r, 0));
        setPadding(p, p + r, p + r, p);
        setWillNotDraw(false);
    }

    @Override
    protected void dispatchDraw(android.graphics.Canvas c) {
        super.dispatchDraw(c);
        if (closeId == null) return;
        float r = closeR(), cx = getWidth() - r, cy = r;
        android.graphics.Paint p = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
        p.setColor(0xFFFFFFFF);
        c.drawCircle(cx, cy, r - dp, p);
        p.setStyle(android.graphics.Paint.Style.STROKE);
        p.setColor(0xFF000000);
        p.setStrokeWidth(1.5f * dp);
        c.drawCircle(cx, cy, r - dp, p);
        float a = r * 0.38f;
        p.setStrokeWidth(2f * dp);
        p.setStrokeCap(android.graphics.Paint.Cap.ROUND);
        c.drawLine(cx - a, cy - a, cx + a, cy + a, p);
        c.drawLine(cx - a, cy + a, cx + a, cy - a, p);
    }

    private boolean onClose(MotionEvent ev) {
        if (closeId == null) return false;
        float r = closeR() * 1.4f; // a little larger than drawn, so a light tap still hits
        float dx = ev.getX() - (getWidth() - closeR()), dy = ev.getY() - closeR();
        return dx * dx + dy * dy <= r * r;
    }

    // A set width (px) from a {type:"width"} entry: the panel is always exactly this wide and its
    // rows fit inside it. 0: as wide as its contents.
    private int fixedW;
    // Set row heights (dp at size 1.0): the pen panel is the same height for every pen.
    private static final float HEADER_H = 24, BAR_H = 36, GRID_H = 33, STROKE_H = 44;

    @Override
    protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
        if (fixedW > 0) widthMeasureSpec = MeasureSpec.makeMeasureSpec(fixedW, MeasureSpec.EXACTLY);
        super.onMeasure(widthMeasureSpec, heightMeasureSpec);
    }

    /** Replace the panel's contents in place (the window stays, so e-ink doesn't blink it). */
    void setEntries(String json) {
        removeAllViews();
        closeId = null;
        keepOpen = false;
        grip = null;
        setMinimumWidth(0);
        fixedW = 0;
        int p0 = px(10 * scale);
        setBackground(panelBg);
        setPadding(p0, p0, p0, p0);
        try {
            JSONArray items = new JSONArray(json);
            for (int i = 0; i < items.length(); i++) addItem(items.getJSONObject(i), scale);
        } catch (Exception e) {
            addView(label("Menu error: " + e.getMessage(), 14 * scale, false));
        }
    }

    private int px(float v) {
        return Math.round(v * dp);
    }

    /** Touches outside don't close this panel (the pen panel's Keep open). */
    boolean keepOpen = false;

    /** The drag bar, when this panel has one. */
    private android.view.View grip;
    private boolean dragging = false;
    private float dragX, dragY;

    boolean hasGrip() {
        return grip != null;
    }

    private boolean onGrip(float x, float y) {
        if (grip == null) return false;
        int[] a = new int[2], b = new int[2];
        grip.getLocationOnScreen(a);
        getLocationOnScreen(b);
        float gx = a[0] - b[0], gy = a[1] - b[1];
        return x >= gx && x < gx + grip.getWidth() && y >= gy - px(4) && y < gy + grip.getHeight() + px(4);
    }

    private TextView label(String text, float sp, boolean bold) {
        TextView t = new TextView(getContext());
        t.setText(text);
        t.setTextSize(sp);
        t.setTextColor(0xFF000000);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private void addItem(JSONObject o, float scale) throws Exception {
        String type = o.optString("type", "item");
        switch (type) {
            case "close": {
                applyClose(o.optString("id", "close"));
                break;
            }
            case "header": {
                TextView t = label(o.optString("label"), 13 * scale, true);
                String note = o.optString("note", "");
                if (note.isEmpty()) {
                    t.setGravity(Gravity.BOTTOM);
                    t.setPadding(0, 0, 0, px(2 * scale));
                    addView(t, new LayoutParams(LayoutParams.MATCH_PARENT, px(HEADER_H * scale)));
                } else {
                    // A small gray note right of the header.
                    LinearLayout row = new LinearLayout(getContext());
                    row.setOrientation(HORIZONTAL);
                    row.setGravity(android.view.Gravity.BOTTOM);
                    row.setPadding(0, 0, 0, px(2 * scale));
                    row.addView(t);
                    TextView n = label(note, 10 * scale, false);
                    n.setTextColor(0xFF666666);
                    n.setSingleLine(true);
                    n.setPadding(px(8 * scale), 0, 0, px(1 * scale));
                    row.addView(n);
                    addView(row, new LayoutParams(LayoutParams.MATCH_PARENT, px(HEADER_H * scale)));
                }
                break;
            }
            case "width": {
                // The panel's width (dp); rows marked full width stretch to it.
                fixedW = px((float) o.optDouble("dp", 0) * scale);
                break;
            }
            case "divider": {
                android.view.View d = new android.view.View(getContext());
                d.setBackgroundColor(0xFF999999);
                LayoutParams dl = new LayoutParams(LayoutParams.MATCH_PARENT, Math.max(1, px(1)));
                dl.setMargins(0, px(6 * scale), 0, px(6 * scale));
                addView(d, dl);
                break;
            }
            case "topbar": {
                // One bar: "Keep open" check on the left, the drag half on the right (only when on).
                boolean on = o.optBoolean("checked", false);
                LinearLayout bar = new LinearLayout(getContext());
                bar.setOrientation(HORIZONTAL);
                bar.setGravity(Gravity.CENTER_VERTICAL);
                GradientDrawable bb = new GradientDrawable();
                bb.setColor(0xFFFFFFFF);
                bb.setStroke(px(1.2f), 0xFF000000);
                bb.setCornerRadius(px(8 * scale));
                bar.setBackground(bb);
                TextView t = label((on ? "\u2611  " : "\u2610  ") + o.optString("label", "Keep open"), 14 * scale, false);
                t.setGravity(Gravity.CENTER_VERTICAL);
                t.setPadding(px(10 * scale), px(6 * scale), px(10 * scale), px(6 * scale));
                final String id = o.optString("id");
                t.setOnClickListener(v -> listener.onOption(id));
                if (on) {
                    bar.addView(t, new LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f));
                    android.view.View d = new android.view.View(getContext());
                    d.setBackgroundColor(0xFF000000);
                    LayoutParams dl = new LayoutParams(Math.max(1, px(1)), px(22 * scale));
                    bar.addView(d, dl);
                    TextView g = label("\u2725  drag", 14 * scale, false);
                    g.setGravity(Gravity.CENTER);
                    g.setPadding(0, px(6 * scale), 0, px(6 * scale));
                    bar.addView(g, new LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f));
                    grip = g;
                } else {
                    bar.addView(t, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));
                }
                LayoutParams bl = new LayoutParams(LayoutParams.MATCH_PARENT, px(BAR_H * scale));
                bl.setMargins(0, 0, 0, px(4 * scale));
                addView(bar, bl);
                break;
            }
            case "segments": {
                // Choices in one rounded bar; each as wide as its word; the chosen one filled black.
                // Thin lines between neighbors that aren't chosen.
                LinearLayout bar = new LinearLayout(getContext());
                bar.setOrientation(HORIZONTAL);
                bar.setGravity(Gravity.CENTER_VERTICAL);
                int ip = px(3 * scale);
                bar.setPadding(ip, ip, ip, ip);
                GradientDrawable bb = new GradientDrawable();
                bb.setColor(0xFFFFFFFF);
                bb.setStroke(px(1.2f), 0xFF000000);
                bb.setCornerRadius(px(8 * scale));
                bar.setBackground(bb);
                JSONArray opts = o.getJSONArray("options");
                // With a set width: smaller text if the words don't fit.
                float textSp = 14 * scale;
                if (fixedW > 0 && opts.length() > 0) {
                    android.graphics.Paint mp = label("", textSp, false).getPaint();
                    float need = 0;
                    for (int i = 0; i < opts.length(); i++) need += mp.measureText(opts.getJSONObject(i).optString("label")) + px(12 * scale) + Math.max(1, px(1));
                    float room = fixedW - 2 * px(10 * scale) - 2 * ip - px(4 * scale);
                    if (need > room) textSp *= Math.max(0.6f, room / need);
                }
                int chosen = -1;
                for (int i = 0; i < opts.length(); i++) if (opts.getJSONObject(i).optBoolean("checked", false)) chosen = i;
                for (int i = 0; i < opts.length(); i++) {
                    JSONObject c = opts.getJSONObject(i);
                    if (i > 0 && i != chosen && i - 1 != chosen) {
                        android.view.View d = new android.view.View(getContext());
                        d.setBackgroundColor(0xFF000000);
                        bar.addView(d, new LayoutParams(Math.max(1, px(1)), px(20 * scale)));
                    } else if (i > 0) {
                        bar.addView(new android.view.View(getContext()), new LayoutParams(Math.max(1, px(1)), px(20 * scale)));
                    }
                    TextView chip = label(c.optString("label"), textSp, false);
                    chip.setGravity(Gravity.CENTER);
                    chip.setSingleLine(true);
                    chip.setPadding(px(6 * scale), 0, px(6 * scale), 0);
                    boolean on = i == chosen;
                    if (on) {
                        GradientDrawable g = new GradientDrawable();
                        g.setCornerRadius(px(6 * scale));
                        g.setColor(0xFF000000);
                        chip.setBackground(g);
                    }
                    chip.setTextColor(on ? 0xFFFFFFFF : 0xFF000000);
                    final String id = c.optString("id");
                    chip.setOnClickListener(v -> listener.onOption(id));
                    // Width: its word plus a share of the spare room.
                    float tw = chip.getPaint().measureText(c.optString("label"));
                    bar.addView(chip, new LayoutParams(0, LayoutParams.MATCH_PARENT, tw + px(12 * scale)));
                }
                LayoutParams bl = new LayoutParams(LayoutParams.MATCH_PARENT, px(BAR_H * scale));
                bl.setMargins(0, 0, 0, px(4 * scale));
                addView(bar, bl);
                break;
            }
            case "grid": {
                // Equal cells, `cols` to a row, at the panel's full width.
                JSONArray opts = o.getJSONArray("options");
                int cols = Math.max(1, o.optInt("cols", 6));
                for (int r = 0; r < opts.length(); r += cols) {
                    LinearLayout row = new LinearLayout(getContext());
                    row.setOrientation(HORIZONTAL);
                    for (int i = r; i < r + cols; i++) {
                        LayoutParams lp = new LayoutParams(0, LayoutParams.MATCH_PARENT, 1f);
                        lp.setMargins(i == r ? 0 : px(3 * scale), 0, 0, px(3 * scale));
                        if (i >= opts.length()) {
                            row.addView(new android.view.View(getContext()), lp);
                            continue;
                        }
                        JSONObject c = opts.getJSONObject(i);
                        TextView chip = label(c.optString("label"), 14 * scale, false);
                        chip.setGravity(Gravity.CENTER);
                        chip.setPadding(0, 0, 0, 0);
                        chip.setSingleLine(true);
                        boolean on = c.optBoolean("checked", false);
                        boolean enabled = c.optBoolean("enabled", true);
                        GradientDrawable g = new GradientDrawable();
                        g.setCornerRadius(px(6 * scale));
                        g.setStroke(px(1), enabled ? 0xFF000000 : 0xFFCCCCCC);
                        g.setColor(on ? 0xFF000000 : 0xFFFFFFFF);
                        chip.setBackground(g);
                        chip.setTextColor(on ? 0xFFFFFFFF : enabled ? 0xFF000000 : 0xFFBBBBBB);
                        final String id = c.optString("id");
                        if (enabled) chip.setOnClickListener(v -> listener.onOption(id));
                        row.addView(chip, lp);
                    }
                    addView(row, new LayoutParams(LayoutParams.MATCH_PARENT, px(GRID_H * scale)));
                }
                break;
            }
            case "stroke": {
                addView(strokeRow(o, scale), new LayoutParams(LayoutParams.MATCH_PARENT, px(STROKE_H * scale)));
                break;
            }
            case "fixed": {
                // Old marker: panels no longer remember sizes (each row has a set height).
                break;
            }
            case "keepOpen": {
                keepOpen = true;
                break;
            }
            case "grip": {
                // A bar with a move sign: drag it (finger or pen) to move the panel.
                TextView g = label("\u2725  drag to move", 12 * scale, false);
                g.setGravity(Gravity.CENTER);
                g.setTextColor(0xFF333333);
                g.setPadding(0, px(4 * scale), 0, px(4 * scale));
                GradientDrawable gb = new GradientDrawable();
                gb.setColor(0xFFEEEEEE);
                gb.setStroke(px(1), 0xFF000000);
                gb.setCornerRadius(px(6 * scale));
                g.setBackground(gb);
                LayoutParams gl = new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT);
                gl.setMargins(0, 0, 0, px(4 * scale));
                addView(g, gl);
                grip = g;
                break;
            }
            case "check": {
                boolean on = o.optBoolean("checked", false);
                TextView t = label((on ? "\u2611  " : "\u2610  ") + o.optString("label"), 13 * scale, false);
                t.setPadding(0, px(2 * scale), px(12 * scale), px(4 * scale));
                final String id = o.optString("id");
                t.setOnClickListener(v -> listener.onOption(id));
                addView(t);
                break;
            }
            case "favs": {
                // Room above for the x's, which sit on the box's top line.
                LayoutParams fl = new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT);
                fl.setMargins(0, px(9 * scale), 0, px(2 * scale));
                addView(favoritesRow(o, scale), fl);
                break;
            }
            case "note": {
                TextView t = label(o.optString("label"), 12 * scale, false);
                t.setTextColor(0xFF555555);
                t.setPadding(0, px(4 * scale), 0, px(2 * scale));
                addView(t);
                break;
            }
            case "row": {
                LinearLayout row = new LinearLayout(getContext());
                row.setOrientation(HORIZONTAL);
                JSONArray opts = o.getJSONArray("options");
                for (int i = 0; i < opts.length(); i++) {
                    JSONObject c = opts.getJSONObject(i);
                    TextView chip = label(c.optString("label"), 14 * scale, false);
                    chip.setGravity(Gravity.CENTER);
                    chip.setMinWidth(px(40 * scale));
                    chip.setPadding(px(8 * scale), px(6 * scale), px(8 * scale), px(6 * scale));
                    boolean on = c.optBoolean("checked", false);
                    boolean enabled = c.optBoolean("enabled", true);
                    GradientDrawable g = new GradientDrawable();
                    g.setCornerRadius(px(6 * scale));
                    g.setStroke(px(1), enabled ? 0xFF000000 : 0xFFCCCCCC);
                    g.setColor(on ? 0xFF000000 : 0xFFFFFFFF);
                    chip.setBackground(g);
                    chip.setTextColor(on ? 0xFFFFFFFF : enabled ? 0xFF000000 : 0xFFBBBBBB);
                    LayoutParams lp = new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
                    lp.setMargins(0, 0, px(6 * scale), px(4 * scale));
                    final String id = c.optString("id");
                    if (enabled) chip.setOnClickListener(v -> listener.onOption(id));
                    row.addView(chip, lp);
                }
                addView(row);
                break;
            }
            default: {
                boolean enabled = o.optBoolean("enabled", true);
                boolean checked = o.optBoolean("checked", false);
                TextView t = label((checked ? "✓  " : "     ") + o.optString("label"), 16 * scale, false);
                t.setPadding(0, px(10 * scale), px(12 * scale), px(10 * scale));
                if (!enabled) t.setTextColor(0xFF999999);
                final String id = o.optString("id");
                if (enabled) t.setOnClickListener(v -> listener.onOption(id));
                addView(t);
                break;
            }
        }
    }

    /** "-" button, a wavy line drawn as thick as the pen (mm on screen) in its color, "+" button. */
    private LinearLayout strokeRow(JSONObject o, float scale) {
        LinearLayout row = new LinearLayout(getContext());
        row.setOrientation(HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(0, px(2 * scale), 0, px(2 * scale));
        row.addView(roundButton("\u2212", o.optString("minusId"), scale));
        final float mm = (float) o.optDouble("mm", 0.3);
        final int color = o.optInt("color", 0xFF000000);
        final boolean taper = o.optBoolean("taper", false);
        final float xdpi = getResources().getDisplayMetrics().xdpi;
        android.view.View wave = new android.view.View(getContext()) {
            @Override
            protected void onDraw(android.graphics.Canvas c) {
                android.graphics.Paint p = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                p.setStyle(android.graphics.Paint.Style.STROKE);
                p.setStrokeCap(android.graphics.Paint.Cap.ROUND);
                p.setStrokeWidth(Math.max(1f, mm / 25.4f * xdpi));
                p.setColor(color);
                float w = getWidth(), h = getHeight(), pad = p.getStrokeWidth() / 2 + px(4);
                android.graphics.Path path = new android.graphics.Path();
                path.moveTo(pad, h / 2);
                path.cubicTo(w * 0.30f, h * 0.10f, w * 0.45f, h * 0.10f, w * 0.55f, h / 2);
                path.cubicTo(w * 0.68f, h * 0.90f, w * 0.85f, h * 0.90f, w - pad, h * 0.40f);
                if (taper) {
                    // Calligraphy: full width in the middle, narrowing to a fifth at both ends.
                    android.graphics.PathMeasure pm = new android.graphics.PathMeasure(path, false);
                    float len = pm.getLength(), full = p.getStrokeWidth();
                    int steps = 80;
                    float[] a = new float[2], b = new float[2];
                    pm.getPosTan(0, a, null);
                    for (int i = 1; i <= steps; i++) {
                        float t = i / (float) steps;
                        pm.getPosTan(len * t, b, null);
                        float mid = (i - 0.5f) / steps;
                        p.setStrokeWidth(Math.max(1f, full * (0.2f + 0.8f * (float) Math.sin(Math.PI * mid))));
                        c.drawLine(a[0], a[1], b[0], b[1], p);
                        a[0] = b[0];
                        a[1] = b[1];
                    }
                    if (color == 0xFFFFFFFF) {
                        // white ink: a thin outline along the center so the line shows
                        android.graphics.Paint e = new android.graphics.Paint(p);
                        e.setColor(0xFF000000);
                        e.setStrokeWidth(px(1));
                        c.drawPath(path, e);
                    }
                    return;
                }
                c.drawPath(path, p);
                if (color == 0xFFFFFFFF) { // white ink: outline it so it shows
                    android.graphics.Paint e = new android.graphics.Paint(p);
                    e.setColor(0xFF000000);
                    e.setStrokeWidth(px(1));
                    android.graphics.Paint inner = new android.graphics.Paint(p);
                    c.drawPath(path, e);
                    inner.setStrokeWidth(Math.max(0f, p.getStrokeWidth() - px(2)));
                    c.drawPath(path, inner);
                }
            }
        };
        LayoutParams wl = new LayoutParams(0, px(40 * scale), 1f);
        wl.setMargins(px(8 * scale), 0, px(8 * scale), 0);
        row.addView(wave, wl);
        row.addView(roundButton("+", o.optString("plusId"), scale));
        return row;
    }

    /** Widest sample line drawn under a favorite (the marker's width), so the row's height is fixed. */
    private static final float MAX_DOT_MM = 3.0f;

    /**
     * Favorites: always the same number of fixed slots in one rounded box. A filled slot shows the
     * nib in its color, the size under it, a short squiggle as wide as the pen draws, and a circled x in its
     * top-right corner that empties it. An empty slot is a blank box with a + that saves the pen in
     * use there. The slot matching the pen in use has a thick border.
     */
    private LinearLayout favoritesRow(JSONObject o, float scale) {
        LinearLayout row = new LinearLayout(getContext());
        row.setOrientation(HORIZONTAL);
        int pad = px(6 * scale);
        row.setPadding(pad, 0, 0, px(2 * scale)); // the x's sit on the box's top line
        row.setGravity(Gravity.CENTER_HORIZONTAL);
        row.setClipChildren(false);
        row.setClipToPadding(false);
        GradientDrawable box = new GradientDrawable();
        box.setColor(0xFFFFFFFF);
        box.setStroke(px(1.2f), 0xFF000000);
        box.setCornerRadius(px(10 * scale));
        row.setBackground(box);
        JSONArray favs = o.optJSONArray("options");
        int n = favs == null ? 0 : favs.length();
        final float xdpi = getResources().getDisplayMetrics().xdpi;
        final float density = dp;
        final int off = px(7 * scale); // how far a cell reaches past its tile's corner (the x overhangs it)
        final int gapR = px(2 * scale);
        int sideW = px(56 * scale);
        if (fixedW > 0 && n > 0) {
            // Slots share the set width edge to edge.
            int inner = fixedW - 2 * px(10 * scale) - pad;
            sideW = inner / n - off - gapR;
        }
        final int side = sideW;
        final int dotRow = Math.round(MAX_DOT_MM / 25.4f * xdpi) + px(6 * scale);
        for (int i = 0; i < n; i++) {
            JSONObject f = favs.optJSONObject(i);
            if (f == null) continue;
            final String id = f.optString("id");
            final boolean empty = f.optBoolean("empty", false);
            final int type = f.optInt("penType", 10);
            final int color = f.optInt("penColor", 0);
            final String size = f.optString("label");
            final boolean on = f.optBoolean("checked", false);
            final float dotPx = Math.max(px(1f), (float) f.optDouble("mm", 0.3) / 25.4f * xdpi);
            android.view.View tile = new android.view.View(getContext()) {
                @Override
                protected void onDraw(android.graphics.Canvas c) {
                    float w = getWidth(), h = getHeight();
                    android.graphics.Paint border = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                    border.setStyle(android.graphics.Paint.Style.STROKE);
                    border.setColor(empty ? 0xFF888888 : 0xFF000000);
                    border.setStrokeWidth((on ? 3.5f : 1.2f) * density);
                    float in = border.getStrokeWidth() / 2 + density;
                    c.drawRoundRect(in, in, w - in, h - in, 8 * density, 8 * density, border);
                    if (empty) {
                        // + in the middle
                        android.graphics.Paint plus = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                        plus.setColor(0xFF555555);
                        plus.setStrokeWidth(2 * density);
                        plus.setStrokeCap(android.graphics.Paint.Cap.ROUND);
                        float arm = Math.min(w, h) * 0.18f;
                        c.drawLine(w / 2 - arm, h / 2, w / 2 + arm, h / 2, plus);
                        c.drawLine(w / 2, h / 2 - arm, w / 2, h / 2 + arm, plus);
                        return;
                    }
                    float s = Math.min(w, h) * 0.55f;
                    PenIcon.draw(c, w / 2, h * 0.40f, s, type, color, density);
                    android.graphics.Paint t = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                    t.setColor(0xFF000000);
                    t.setTextAlign(android.graphics.Paint.Align.CENTER);
                    t.setTextSize(h * 0.20f);
                    c.drawText(size, w / 2, h * 0.88f, t);
                }
            };
            android.view.View dot = new android.view.View(getContext()) {
                @Override
                protected void onDraw(android.graphics.Canvas c) {
                    if (empty) return;
                    // A short squiggle at the pen's true width and color. Ink and calligraphy
                    // taper at the ends; the marker has flat ends.
                    android.graphics.Paint p = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                    p.setStyle(android.graphics.Paint.Style.STROKE);
                    p.setColor(PenIcon.argbOf(color));
                    boolean marker = type == 11;
                    p.setStrokeCap(marker ? android.graphics.Paint.Cap.BUTT : android.graphics.Paint.Cap.ROUND);
                    boolean taper = type == 16 || type == 15;
                    float w0 = getWidth() * 0.16f, w1 = getWidth() * 0.84f, cy = getHeight() / 2f;
                    float amp = Math.min(getHeight() / 2f - dotPx / 2f - density, 4 * density);
                    int n = 24;
                    float px0 = w0, py0 = cy;
                    boolean outline = color == -102 || color == 254; // light gray / white: thin black edge so it shows
                    android.graphics.Path whole = new android.graphics.Path();
                    whole.moveTo(px0, py0);
                    for (int k = 1; k <= n; k++) {
                        float t = k / (float) n;
                        float x1 = w0 + (w1 - w0) * t;
                        float y1 = cy - amp * (float) Math.sin(t * Math.PI * 2);
                        float tm = (k - 0.5f) / n;
                        float wk = taper ? dotPx * (0.35f + 0.65f * (float) Math.sin(tm * Math.PI)) : dotPx;
                        if (type == 15) wk *= 0.55f + 0.45f * Math.abs((float) Math.cos(tm * Math.PI * 2)); // calligraphy: nib angle
                        p.setStrokeWidth(Math.max(density * 0.8f, wk));
                        if (taper) c.drawLine(px0, py0, x1, y1, p);
                        whole.lineTo(x1, y1);
                        px0 = x1;
                        py0 = y1;
                    }
                    if (!taper) {
                        p.setStrokeJoin(android.graphics.Paint.Join.ROUND);
                        if (outline) {
                            // A slightly wider black line under the color one: a clean thin edge.
                            android.graphics.Paint e = new android.graphics.Paint(p);
                            e.setColor(0xFF000000);
                            e.setStrokeWidth(dotPx + 1.6f * density);
                            c.drawPath(whole, e);
                        }
                        p.setStrokeWidth(dotPx);
                        c.drawPath(whole, p);
                    }
                }
            };
            tile.setClickable(true);
            tile.setOnClickListener(x -> listener.onOption(id));
            LinearLayout column = new LinearLayout(getContext());
            column.setOrientation(VERTICAL);
            column.addView(tile, new LayoutParams(side, side));
            column.addView(dot, new LayoutParams(side, dotRow));
            android.widget.FrameLayout cell = new android.widget.FrameLayout(getContext());
            final int xr = px(13 * scale); // the x's touch radius
            cell.setClipChildren(false);
            cell.setClipToPadding(false);
            android.widget.FrameLayout.LayoutParams colLp = new android.widget.FrameLayout.LayoutParams(side, LayoutParams.WRAP_CONTENT);
            colLp.setMargins(0, off, off, 0);
            cell.addView(column, colLp);
            if (!empty) {
                // Circled x at the tile's top-right corner: empties the slot. Its touch area is
                // larger than the drawing so a quick, light tap still hits it.
                final String deleteId = f.optString("deleteId");
                android.view.View x = new android.view.View(getContext()) {
                    @Override
                    protected void onDraw(android.graphics.Canvas c) {
                        float r = 7.5f * density * scale;
                        float cx = getWidth() / 2f, cy = getHeight() / 2f; // on the tile's corner
                        android.graphics.Paint p = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                        p.setStyle(android.graphics.Paint.Style.FILL);
                        p.setColor(0xFFFFFFFF);
                        c.drawCircle(cx, cy, r, p);
                        p.setStyle(android.graphics.Paint.Style.STROKE);
                        p.setColor(0xFF000000);
                        p.setStrokeWidth(1.3f * density);
                        c.drawCircle(cx, cy, r, p);
                        float a = r * 0.45f;
                        p.setStrokeCap(android.graphics.Paint.Cap.ROUND);
                        c.drawLine(cx - a, cy - a, cx + a, cy + a, p);
                        c.drawLine(cx - a, cy + a, cx + a, cy - a, p);
                    }
                };
                x.setClickable(true);
                x.setOnClickListener(v -> listener.onOption(deleteId));
                int xs = 2 * xr;
                android.widget.FrameLayout.LayoutParams xl = new android.widget.FrameLayout.LayoutParams(xs, xs);
                xl.gravity = Gravity.TOP | Gravity.END;
                xl.setMargins(0, -xr, off - xr, 0); // centered on the box's top line, over the tile's right edge
                cell.addView(x, xl); // added last: on top of the tile, and found first by taps
            }
            LayoutParams lp = new LayoutParams(side + off, LayoutParams.WRAP_CONTENT);
            lp.setMargins(0, 0, gapR, 0);
            row.addView(cell, lp);
        }
        return row;
    }

    private TextView roundButton(String text, final String id, float scale) {
        TextView b = label(text, 20 * scale, false);
        b.setGravity(Gravity.CENTER);
        int size = px(38 * scale);
        b.setLayoutParams(new LayoutParams(size, size));
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.OVAL);
        boolean enabled = !id.isEmpty(); // no id: that step isn't available, shown grayed out
        g.setStroke(px(1.5f), enabled ? 0xFF000000 : 0xFFCCCCCC);
        g.setColor(0xFFFFFFFF);
        b.setBackground(g);
        b.setTextColor(enabled ? 0xFF000000 : 0xFFBBBBBB);
        b.setPadding(0, 0, 0, 0);
        if (enabled) b.setOnClickListener(v -> listener.onOption(id));
        return b;
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        OwnTouches.note(ev);
        if (ev.getActionMasked() == MotionEvent.ACTION_OUTSIDE) {
            listener.onOutsideTouch(ev.getX(), ev.getY());
            return true;
        }
        pen.onTouch(ev);
        // The grip: drag the panel (finger or pen).
        int act = ev.getActionMasked();
        if (act == MotionEvent.ACTION_DOWN && ev.getToolType(0) != MotionEvent.TOOL_TYPE_ERASER && onGrip(ev.getX(), ev.getY())) {
            dragging = true;
            dragX = ev.getRawX();
            dragY = ev.getRawY();
            listener.onDrag(0, 0, 0);
            return true;
        }
        if (dragging) {
            if (act == MotionEvent.ACTION_MOVE) listener.onDrag(1, ev.getRawX() - dragX, ev.getRawY() - dragY);
            else if (act == MotionEvent.ACTION_UP || act == MotionEvent.ACTION_CANCEL) {
                dragging = false;
                listener.onDrag(2, ev.getRawX() - dragX, ev.getRawY() - dragY);
            }
            return true;
        }
        if (closeId != null && ev.getActionMasked() == MotionEvent.ACTION_DOWN && onClose(ev)) {
            listener.onOption(closeId);
            return true;
        }
        // Ignore the pen's eraser end, take everything else.
        if (ev.getToolType(0) == MotionEvent.TOOL_TYPE_ERASER) return true;
        if (ev.getToolType(0) == MotionEvent.TOOL_TYPE_STYLUS) {
            // The pen acts the moment it touches, so a quick, light tap still counts; the rest of
            // that touch is ignored so its lift doesn't tap again.
            if (ev.getActionMasked() == MotionEvent.ACTION_DOWN) {
                android.view.View hit = clickableAt(this, ev.getX(), ev.getY());
                if (hit != null) hit.performClick();
            }
            return true;
        }
        super.dispatchTouchEvent(ev);
        return true;
    }

    /** The innermost clickable view under x/y (coordinates relative to group). */
    private static android.view.View clickableAt(android.view.ViewGroup group, float x, float y) {
        for (int i = group.getChildCount() - 1; i >= 0; i--) {
            android.view.View c = group.getChildAt(i);
            if (c.getVisibility() != VISIBLE) continue;
            if (x < c.getLeft() || x >= c.getRight() || y < c.getTop() || y >= c.getBottom()) continue;
            float cx = x - c.getLeft() + c.getScrollX(), cy = y - c.getTop() + c.getScrollY();
            if (c instanceof android.view.ViewGroup) {
                android.view.View inner = clickableAt((android.view.ViewGroup) c, cx, cy);
                if (inner != null) return inner;
            }
            if (c.isClickable()) return c;
        }
        return null;
    }

    @Override
    public boolean dispatchHoverEvent(MotionEvent ev) {
        // Watch the pen over the whole panel, including its buttons, then let them hover as usual.
        boolean mine = pen.onHover(ev);
        return super.dispatchHoverEvent(ev) || mine;
    }

    void forgetPen() {
        pen.reset();
    }
}
