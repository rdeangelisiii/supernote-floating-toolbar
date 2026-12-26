package com.sntoolbar;

import android.content.Context;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.WindowManager;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The Freeform layout: every button is a small window of its own (a ToolbarView with one button), so the
 * page between them stays free. The buttons stay put, except with "Move buttons on the note": while one
 * finger holds a button, another finger can drag a different one. Where a dragged button ends up
 * (magnet, no overlap) is decided in JS (src/freeform.ts), which sends the places back.
 */
final class FreeToolbar implements ToolbarView.Fingers {

    interface Listener {
        void onTap(String button);
        void onHoldSettings();
        void onQuickTap(int id, int taps, List<int[]> strokes);
        /** The pen came to a button or left it: noInkRects and penOnQuick may have changed. */
        void onPen();
        void onDragStart();
        /** A button (P, L, E, S, 1, 2 or 3) was let go: its middle on the screen, and the screen's size. */
        void onMoved(String key, int x, int y, int w, int h);
    }

    /** What the buttons look like: all that ToolbarView needs to know. */
    static final class Look {
        int size, penType, penColor;
        String penLabel, customs, activeTool;
        boolean eraserRegion, holdSettings;
    }

    private static final long FAST_MS = 3000;     // fast screen updates, after the last move at most
    private static final long AFTER_PAIR_MS = 1000;

    private static final class Button {
        final String id;
        ToolbarView view;
        WindowManager.LayoutParams params;
        String drawn = "";
        boolean penNear, penOnQuick;

        Button(String id) {
            this.id = id;
        }
    }

    /** A finger on a button. */
    private static final class Finger {
        final Button on;
        final float rawX, rawY;
        final int winX, winY;

        Finger(Button on, MotionEvent ev) {
            this.on = on;
            rawX = ev.getRawX();
            rawY = ev.getRawY();
            winX = on.params.x;
            winY = on.params.y;
        }
    }

    private final Context ctx;
    private final WindowManager wm;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final float dp;

    private final Map<String, Button> buttons = new LinkedHashMap<>(); // by button id
    private final Map<String, float[]> tall = new HashMap<>(), wide = new HashMap<>(); // by name (P, L, ...)
    private Look look = new Look();
    private boolean shown = false, canMove = false;
    private String tapped; // the button used last: panels open beside it

    private final List<Finger> fingers = new ArrayList<>();
    private boolean pair = false; // two or more at once: they move buttons, and tap none until all are up
    private Finger dragged;
    private volatile boolean handling = false;
    private volatile long handledUntil = 0;
    private boolean moveQueued = false;
    private final Runnable applyMove = () -> {
        moveQueued = false;
        if (dragged != null) update(dragged.on);
    };
    private final Runnable slow = () -> {
        if (!EinkFast.magNeeds) EinkFast.set(ctx(), false);
    };

    FreeToolbar(Context ctx, WindowManager wm, Listener listener) {
        this.ctx = ctx;
        this.wm = wm;
        this.listener = listener;
        dp = ctx.getResources().getDisplayMetrics().density;
    }

    private Context ctx() {
        return ctx;
    }

    boolean isUp() {
        return shown;
    }

    /**
     * ids: the buttons to show ("pen", "custom1", ...). json: {move: bool, tall: {P: [x, y], ...}, wide:
     * {...}}, each button's middle on the screen held upright, and turned on its side.
     */
    void configure(List<String> ids, String json, Look l) {
        look = l;
        try {
            org.json.JSONObject o = new org.json.JSONObject(json);
            canMove = o.optBoolean("move");
            read(o.optJSONObject("tall"), tall);
            read(o.optJSONObject("wide"), wide);
        } catch (Exception e) {
            Log.w("FloatingToolbar", "freeform layout: " + e);
        }
        for (String id : new ArrayList<>(buttons.keySet())) {
            if (ids.contains(id)) continue;
            Button b = buttons.remove(id);
            if (shown) remove(b);
        }
        for (String id : ids) {
            Button b = buttons.get(id);
            if (b == null) buttons.put(id, b = make(id));
            draw(b);
            if (!shown) continue;
            if (b.params == null) add(b);
            else if (dragged == null || dragged.on != b) place(b);
        }
    }

    private static void read(org.json.JSONObject o, Map<String, float[]> to) {
        to.clear();
        if (o == null) return;
        for (java.util.Iterator<String> i = o.keys(); i.hasNext(); ) {
            String k = i.next();
            org.json.JSONArray p = o.optJSONArray(k);
            if (p != null && p.length() == 2) to.put(k, new float[]{(float) p.optDouble(0), (float) p.optDouble(1)});
        }
    }

    void show() {
        if (shown) return;
        shown = true;
        for (Button b : buttons.values()) add(b);
    }

    void hide() {
        if (!shown) return;
        shown = false;
        for (Button b : buttons.values()) remove(b);
    }

    // ------------------------------------------------------------------ one button

    private Button make(String id) {
        Button b = new Button(id);
        b.view = new ToolbarView(ctx, new ToolbarView.Listener() {
            @Override
            public void onButtonTap(String button) {
                tapped = id;
                listener.onTap(button);
            }

            @Override
            public void onHoldSettings() {
                tapped = id;
                listener.onHoldSettings();
            }

            @Override
            public void onQuickTap(int n, int taps, List<int[]> strokes) {
                tapped = id;
                listener.onQuickTap(n, taps, strokes);
            }

            @Override
            public void onPenNear(boolean near) {
                b.penNear = near;
                listener.onPen();
            }

            @Override
            public void onPenOnTab(boolean on) {
                b.penOnQuick = on;
                listener.onPen();
            }

            // It never moves by itself.
            @Override
            public void onDragStart() {}

            @Override
            public void onDragMove(int x, int y) {}

            @Override
            public void onDragEnd() {}
        });
        b.view.setAlone(id, this);
        return b;
    }

    /** Redraws a button only when something it shows has changed. */
    private void draw(Button b) {
        boolean pen = ToolbarView.PEN.equals(b.id), custom = b.id.startsWith("custom");
        String now = look.size + "|" + look.holdSettings
                + (pen ? "|" + look.penLabel + "|" + look.penType + "|" + look.penColor : "") + (custom ? "|" + look.customs : "");
        if (!now.equals(b.drawn)) {
            b.drawn = now;
            if (pen) {
                b.view.setPenType(look.penType);
                b.view.setPenColor(look.penColor);
            }
            if (custom) b.view.setCustoms(look.customs);
            b.view.setHoldForSettings(look.holdSettings);
            b.view.configure(look.size, true, ToolbarView.MOVE_LOCKED, look.penLabel);
        }
        b.view.setEraserRegion(look.eraserRegion);
        b.view.setActiveTool(b.id.equals(look.activeTool) ? look.activeTool : null);
    }

    void setActiveTool(String tool) {
        look.activeTool = tool;
        for (Button b : buttons.values()) b.view.setActiveTool(b.id.equals(tool) ? tool : null);
    }

    void setEraserRegion(boolean region) {
        look.eraserRegion = region;
        for (Button b : buttons.values()) b.view.setEraserRegion(region);
    }

    void quickDone(int id, boolean known) {
        for (Button b : buttons.values()) b.view.quickDone(id, known);
    }

    private int[] screen() {
        DisplayMetrics m = new DisplayMetrics();
        wm.getDefaultDisplay().getRealMetrics(m);
        return new int[]{m.widthPixels, m.heightPixels};
    }

    /** Sets where its window goes. True if that's somewhere else than now. */
    private boolean toPlace(Button b) {
        int[] s = screen();
        float[] p = (s[0] > s[1] ? wide : tall).get(ToolbarView.keyOf(b.id));
        if (p == null) p = new float[]{s[0] / 2f, s[1] / 2f};
        return moveTo(b, Math.round(p[0] - b.view.viewWidth() / 2f), Math.round(p[1] - b.view.viewHeight() / 2f));
    }

    /** Keeps the whole circle on the screen (the window's clear border may hang over). */
    private boolean moveTo(Button b, int x, int y) {
        int[] s = screen();
        int in = b.view.edgeInset() - b.view.edgeGap();
        x = Math.max(-in, Math.min(s[0] - b.view.viewWidth() + in, x));
        y = Math.max(-in, Math.min(s[1] - b.view.viewHeight() + in, y));
        if (b.params.x == x && b.params.y == y) return false;
        b.params.x = x;
        b.params.y = y;
        return true;
    }

    private void place(Button b) {
        if (toPlace(b)) update(b);
    }

    private void update(Button b) {
        if (!shown || b.params == null) return;
        try {
            wm.updateViewLayout(b.view, b.params);
        } catch (Exception e) {
            Log.w("FloatingToolbar", "move a button: " + e);
        }
    }

    @SuppressWarnings("deprecation")
    private void add(Button b) {
        b.params = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
                        // A second finger reaches the button it's on, not the first one's window.
                        | WindowManager.LayoutParams.FLAG_SPLIT_TOUCH,
                PixelFormat.TRANSLUCENT);
        b.params.gravity = Gravity.TOP | Gravity.START;
        toPlace(b);
        try {
            wm.addView(b.view, b.params);
        } catch (Exception e) {
            Log.e("FloatingToolbar", "could not show a button: " + e);
            b.params = null;
        }
    }

    private void remove(Button b) {
        if (b.params == null) return;
        fingers.removeIf(f -> f.on == b);
        if (fingers.isEmpty()) pair = handling = false;
        if (dragged != null && dragged.on == b) settle();
        b.view.dropTouch();
        b.view.quickReset();
        b.penNear = b.penOnQuick = false;
        try {
            wm.removeView(b.view);
        } catch (Exception e) {
            Log.w("FloatingToolbar", "remove a button: " + e);
        }
        b.params = null;
    }

    private static Rect rect(Button b) {
        return new Rect(b.params.x, b.params.y, b.params.x + b.view.viewWidth(), b.params.y + b.view.viewHeight());
    }

    /** A button is at this place on the screen. */
    boolean contains(int x, int y) {
        for (Button b : buttons.values()) if (b.params != null && rect(b).contains(x, y)) return true;
        return false;
    }

    /** The button used last (else the first one), for panels and messages that open beside it. Null: none is up. */
    Rect rect() {
        Button b = buttons.get(tapped);
        if (b != null && b.params != null) return rect(b);
        for (Button o : buttons.values()) if (o.params != null) return rect(o);
        return null;
    }

    /** Where NOTE must not ink now: the buttons the pen is at. */
    List<Rect> noInkRects() {
        List<Rect> out = new ArrayList<>();
        for (Button b : buttons.values()) {
            if (!b.penNear || b.params == null) continue;
            for (Rect r : b.view.noInkRects()) {
                r.offset(b.params.x, b.params.y);
                out.add(r);
            }
        }
        return out;
    }

    /** The pen is at a Quick Tap button: no ink anywhere, since a line may run past it. */
    boolean penOnQuick() {
        for (Button b : buttons.values()) if (b.penOnQuick) return true;
        return false;
    }

    int hoverEventCount() {
        int n = 0;
        for (Button b : buttons.values()) n += b.view.hoverEventCount();
        return n;
    }

    // ------------------------------------------------------------------ hold one button, drag another

    /** Two fingers are on buttons, or just were: not a gesture on the page. */
    boolean handlingFingers() {
        return handling || System.currentTimeMillis() < handledUntil;
    }

    private Button of(ToolbarView v) {
        for (Button b : buttons.values()) if (b.view == v) return b;
        return null;
    }

    private Finger on(ToolbarView v) {
        for (Finger f : fingers) if (f.on.view == v) return f;
        return null;
    }

    @Override
    public boolean onFinger(ToolbarView v, MotionEvent ev) {
        int a = ev.getActionMasked();
        Finger f = on(v);
        if (a == MotionEvent.ACTION_DOWN) {
            if (f != null) fingers.remove(f); // its end never came
            Button b = of(v);
            if (!canMove || b == null || b.params == null || ev.getToolType(0) != MotionEvent.TOOL_TYPE_FINGER) return false;
            fingers.add(new Finger(b, ev));
            if (fingers.size() < 2) return false; // alone: the button works as usual
            // From now on neither finger taps its button, and the hold that opens Settings is canceled.
            pair = handling = true;
            for (Finger o : fingers) o.on.view.dropTouch();
            return true;
        }
        if (f == null) return false;
        if (a == MotionEvent.ACTION_MOVE) {
            if (!pair) return false;
            float dx = ev.getRawX() - f.rawX, dy = ev.getRawY() - f.rawY;
            if (dragged == null && fingers.size() > 1 && Math.hypot(dx, dy) > 12 * dp) {
                // The one that moves is dragged; the other holds.
                dragged = f;
                v.setLifted(true);
                EinkFast.set(ctx, true);
                listener.onDragStart();
            }
            if (dragged == f) {
                main.removeCallbacks(slow);
                main.postDelayed(slow, FAST_MS);
                if (moveTo(f.on, f.winX + Math.round(dx), f.winY + Math.round(dy)) && !moveQueued) {
                    moveQueued = true; // only the latest place is drawn
                    main.post(applyMove);
                }
            }
            return true;
        }
        if (a != MotionEvent.ACTION_UP && a != MotionEvent.ACTION_CANCEL) return pair;
        fingers.remove(f);
        boolean was = pair;
        // Letting go of either ends it: a button only moves while another one is held.
        if (dragged != null && (dragged == f || fingers.size() < 2)) drop();
        if (fingers.isEmpty() && pair) {
            pair = handling = false;
            handledUntil = System.currentTimeMillis() + AFTER_PAIR_MS;
        }
        return was;
    }

    private void drop() {
        Button b = dragged.on;
        settle();
        update(b);
        int[] s = screen();
        listener.onMoved(ToolbarView.keyOf(b.id), Math.round(b.params.x + b.view.viewWidth() / 2f),
                Math.round(b.params.y + b.view.viewHeight() / 2f), s[0], s[1]);
    }

    /** No button is dragged any more. */
    private void settle() {
        main.removeCallbacks(applyMove);
        moveQueued = false;
        handling = pair;
        if (dragged == null) return;
        dragged.on.view.setLifted(false);
        dragged = null;
        main.removeCallbacks(slow);
        slow.run();
    }

    /** The screen was turned. */
    @Override
    public void onTurned(ToolbarView v) {
        Button b = of(v);
        if (b != null && b.params != null && (dragged == null || dragged.on != b)) place(b);
    }
}
