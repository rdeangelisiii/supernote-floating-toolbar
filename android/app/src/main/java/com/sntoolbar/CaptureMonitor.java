package com.sntoolbar;

import android.content.Context;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Display;
import android.view.InputChannel;
import android.view.InputEvent;
import android.view.InputEventReceiver;
import android.view.KeyEvent;
import android.view.MotionEvent;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Capture (test bed for a future, separate plugin): watches every touch, pen and button event on
 * the screen through an Android input monitor, without taking them from NOTE, and reports
 * gestures by id (the list is in src/capture.ts, CAPTURE_EVENTS):
 *   button while hovering: btnClick1/2/3
 *   pen tip:               penTap, penDouble, penTriple, penHold (still for 1 s)
 *   eraser end:            eraserNear, eraserDouble, eraserTriple
 *   fingers:               fTap1/2/3, f2Tap, f2Double, f3Double, f4Double, fLong (1 s)
 *   used                   a stroke was made on the page while waiting for one (setQuick; a shortcut's Quick use)
 *   away                   the pen left the screen's range (for "return to the previous tool")
 *   spread / pinch:        f2Spread, f2Pinch, f3Spread, f3Pinch (for MagWrite; words: "x,y" center)
 * Android tells it of the pen only while it touches; the button and the pen's coming and going are from
 * PenLog (penKey). Side bar gestures come from SideBarWatcher. What a gesture does is decided in JS.
 * Unofficial: an input monitor is a hidden Android feature for system apps; the plugin host runs
 * as the system user, so it may be allowed.
 */
final class CaptureMonitor {
    interface Listener {
        void onGesture(String gesture, String words);
        /**
         * A double or triple tap of the pen's tip, in place of onGesture. taps: "left,top,right,bottom,moved,count,inks":
         * where they touched down, how far the pen moved at most, how many, and HostLog.inks from before them.
         */
        default void onTaps(String gesture, String words, String taps) { onGesture(gesture, words); }
        /** The pen left the screen at x, y (NOTE in front). */
        default void onPenUp(int x, int y) {}
        boolean noteInFront();
        /** A pen touch anywhere on the screen, on the capture thread (NOTE in front). */
        default void onPenTouch(MotionEvent ev, int action, int tool) {}
    }

    private static final long CLICK_MS = 400;       // press to release, for a click or tap
    private static final long PRESS_MS = 500;       // the same for the stylus button
    private static final long HELD_MS = 40;         // the button is down this soon after the pen arrives: it was held already
    private static final long MULTI_MS = 350;       // wait for another click or tap
    private static final long AWAY_MS = 120;        // hover exit with no pen event after it: out of range
    private static final long QUICK_MS = 40;         // NOTE takes in the stroke before its tool is changed
    private static final long PEN_HOLD_MS = 1000;
    private static final long FINGER_HOLD_MS = 1000;

    /**
     * Pen tip taps count together (double, triple) when each touches down within tapGap ms of the one
     * before touching down, and all of them are within tapNear pixels of each other (Settings > Shortcuts > Pen tip; the try
     * window there, joinTaps in src/capture.ts, has the same rule).
     */
    static volatile long tapGap = 250;
    static volatile float tapNear = 24;
    /** How long the eraser end is held close, without touching, before it counts as brought close (0: at once). */
    static volatile long eraserMs = 0;

    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());
    private float pxPerMm; // set in the constructor (not final: the timers below read it)
    private HandlerThread thread;
    private Handler work; // the capture thread's handler (timers)
    private Object monitor;
    private InputEventReceiver receiver;
    private String status = "off";
    /** Gesture ids that are set to do something: decides whether a tap waits for another tap. */
    volatile Set<String> enabled = new HashSet<>();

    // Counts, for the status line.
    private int events, hover, penTouch, finger, buttonEvents, keys, other;

    CaptureMonitor(Context ctx, Listener listener) {
        this.listener = listener;
        pxPerMm = ctx.getResources().getDisplayMetrics().xdpi / 25.4f;
    }

    boolean isRunning() {
        return receiver != null;
    }

    /** Start the input monitor; returns a status line. */
    synchronized String start() {
        if (receiver != null) return status;
        try {
            Class<?> imc = Class.forName("android.hardware.input.InputManager");
            Object im = imc.getMethod("getInstance").invoke(null);
            monitor = imc.getMethod("monitorGestureInput", String.class, int.class)
                    .invoke(im, "FloatingToolbarCapture", Display.DEFAULT_DISPLAY);
            InputChannel ch = (InputChannel) monitor.getClass().getMethod("getInputChannel").invoke(monitor);
            thread = new HandlerThread("capture");
            thread.start();
            work = new Handler(thread.getLooper());
            receiver = new InputEventReceiver(ch, thread.getLooper()) {
                @Override
                public void onInputEvent(InputEvent event) {
                    try {
                        handle(event);
                    } catch (Throwable t) {
                        status = "working, but an event failed: " + t;
                    }
                    finishInputEvent(event, false);
                }
            };
            status = "working";
        } catch (Throwable t) {
            Throwable c = t.getCause() != null ? t.getCause() : t;
            status = "not available (" + c.getClass().getSimpleName() + ": " + c.getMessage() + ")";
            stopQuietly();
        }
        return status;
    }

    synchronized void stop() {
        stopQuietly();
        status = "off";
    }

    private void stopQuietly() {
        try {
            if (receiver != null) receiver.dispose();
        } catch (Throwable ignored) {
        }
        receiver = null;
        try {
            if (monitor != null) monitor.getClass().getMethod("dispose").invoke(monitor);
        } catch (Throwable ignored) {
        }
        monitor = null;
        if (thread != null) thread.quitSafely();
        thread = null;
        work = null;
    }

    String stats() {
        return "Input monitor: " + status + ". Events seen: " + events + " (pen hover " + hover + ", pen touch "
                + penTouch + ", finger " + finger + ", button " + buttonEvents + ", keys " + keys + ", other " + other + ")";
    }

    // ---------------------------------------------------------------- events (capture thread)

    private void handle(InputEvent e) {
        events++;
        if (e instanceof KeyEvent) {
            keys++;
            KeyEvent k = (KeyEvent) e;
            if (TestRecorder.isActive()) {
                TestRecorder.add("MONITOR", "KEY " + (k.getAction() == KeyEvent.ACTION_DOWN ? "down" : "up") + " code=" + k.getKeyCode()
                        + " (" + KeyEvent.keyCodeToString(k.getKeyCode()) + ") scan=" + k.getScanCode());
            }
            return;
        }
        if (!(e instanceof MotionEvent)) {
            other++;
            return;
        }
        MotionEvent ev = (MotionEvent) e;
        int a = ev.getActionMasked();
        int tool = ev.getToolType(0);
        boolean pen = tool == MotionEvent.TOOL_TYPE_STYLUS || tool == MotionEvent.TOOL_TYPE_ERASER;
        boolean hoverEvt = a == MotionEvent.ACTION_HOVER_ENTER || a == MotionEvent.ACTION_HOVER_MOVE || a == MotionEvent.ACTION_HOVER_EXIT;
        if (pen && hoverEvt) hover++;
        else if (pen) penTouch++;
        else if (tool == MotionEvent.TOOL_TYPE_FINGER) finger++;
        else other++;
        if (a == MotionEvent.ACTION_BUTTON_PRESS || a == MotionEvent.ACTION_BUTTON_RELEASE) buttonEvents++;
        record(ev, a, tool);
        if (!listener.noteInFront()) return;
        if (pen) {
            penEvent(ev, a, tool);
            if (!hoverEvt) listener.onPenTouch(ev, a, tool);
        }
        else if (tool == MotionEvent.TOOL_TYPE_FINGER) fingerEvent(ev, a);
    }

    private int moveCount, lastRecButtons = -1, lastRecTool = -1;

    /** Recording: every change, but only every 25th plain move (the pen hovers a lot). */
    private void record(MotionEvent ev, int a, int tool) {
        if (!TestRecorder.isActive()) return;
        boolean move = a == MotionEvent.ACTION_MOVE || a == MotionEvent.ACTION_HOVER_MOVE;
        int b = ev.getButtonState();
        if (move && b == lastRecButtons && tool == lastRecTool && (++moveCount % 25) != 0) return;
        lastRecButtons = b;
        lastRecTool = tool;
        TestRecorder.add("MONITOR", String.format(Locale.US, "%s tool=%d x=%.1f y=%.1f p=%.3f buttons=0x%x pointers=%d source=0x%x",
                MotionEvent.actionToString(ev.getAction()), tool, ev.getX(), ev.getY(), ev.getPressure(), b,
                ev.getPointerCount(), ev.getSource()));
    }

    // ---------------------------------------------------------------- counting clicks and taps
    // A click or tap adds to its kind's count; the count is reported once no other one follows
    // within MULTI_MS, or at once when no higher count is set to do anything.

    private static final class Counter {
        final String kind;
        final String[] ids;   // gesture id for count 1, 2, 3 (null: nothing)
        final String[] words;
        int count;
        float x, y;
        long lastAt;
        final Runnable done;

        Counter(CaptureMonitor m, String kind, String[] ids, String[] words) {
            this.kind = kind;
            this.ids = ids;
            this.words = words;
            done = () -> m.finish(this);
        }
    }

    private final Map<String, Counter> counters = new HashMap<>();

    private Counter counter(String kind, String[] ids, String[] words) {
        Counter c = counters.get(kind);
        if (c == null) {
            c = new Counter(this, kind, ids, words);
            counters.put(kind, c);
        }
        return c;
    }

    /** One click or tap of a kind at x/y (px); taps far apart start a new count. */
    private void hit(Counter c, float x, float y, boolean placed) {
        long now = System.currentTimeMillis();
        work.removeCallbacks(c.done);
        boolean near = !placed || Math.hypot(x - c.x, y - c.y) < 15 * pxPerMm;
        if (c.count > 0 && now - c.lastAt < MULTI_MS + PRESS_MS && near) c.count++;
        else {
            c.count = 1;
            c.x = x;
            c.y = y;
        }
        c.lastAt = now;
        int n = Math.min(c.count, c.ids.length);
        boolean higher = false;
        for (int i = n; i < c.ids.length; i++) if (c.ids[i] != null && enabled.contains(c.ids[i])) higher = true;
        if (!higher) finish(c);
        else work.postDelayed(c.done, MULTI_MS);
    }

    private void finish(Counter c) {
        work.removeCallbacks(c.done);
        int n = Math.min(c.count, c.ids.length);
        c.count = 0;
        if (n < 1 || c.ids[n - 1] == null) return;
        if (c != tipTaps || n < 2) {
            gesture(c.ids[n - 1], c.words[n - 1]);
            return;
        }
        touchedSince = touching;
        final String g = c.ids[n - 1], words = c.words[n - 1];
        final String taps = Math.round(tipL) + "," + Math.round(tipT) + "," + Math.round(tipR) + "," + Math.round(tipB) + "," + Math.round(tipMoved) + "," + n + "," + tipInks;
        if (TestRecorder.isActive()) TestRecorder.add("CAPTURE", g + " (" + words + ") " + taps);
        main.post(() -> listener.onTaps(g, words, taps));
    }

    // ---------------------------------------------------------------- pen

    private final Counter tipTaps = new Counter(this, "tip", new String[]{"penTap", "penDouble", "penTriple"},
            new String[]{"Pen tip tap", "Pen tip double tap", "Pen tip triple tap"});
    private int penDownInks; // HostLog.inks when the pen touched down
    private long tipDown; // when the latest of them touched down (the event's own time)
    private int tipChecks = 0; // taps being checked for our own windows
    private float tipL, tipT, tipR, tipB, tipMoved; // where they touched down together, and the most the pen moved in one
    private final float[] tipX = new float[3], tipY = new float[3]; // where each did
    private int tipInks; // HostLog.inks before the first
    /** The pen has touched the screen since the latest double or triple tap was told of. */
    volatile boolean touchedSince = false;

    /** A tap of the pen's tip that touched down at `down` (uptime). */
    private void tipTap(long down, float x, float y, float moved, int inks) {
        Counter c = tipTaps;
        work.removeCallbacks(tipDone);
        boolean together = down - tipDown <= tapGap;
        for (int i = 0; i < c.count; i++) if (Math.hypot(x - tipX[i], y - tipY[i]) > tapNear) together = false;
        if (c.count > 0 && !together) finish(c); // the ones before are done
        if (c.count == 0) {
            tipL = tipR = x;
            tipT = tipB = y;
            tipMoved = 0;
            tipInks = inks;
        }
        tipX[c.count] = x;
        tipY[c.count] = y;
        c.count++;
        tipL = Math.min(tipL, x);
        tipT = Math.min(tipT, y);
        tipR = Math.max(tipR, x);
        tipB = Math.max(tipB, y);
        tipMoved = Math.max(tipMoved, moved);
        tipDown = down;
        boolean higher = false;
        for (int i = c.count; i < c.ids.length; i++) if (enabled.contains(c.ids[i])) higher = true;
        if (!higher) finish(c);
        else work.postDelayed(tipDone, Math.max(0, down + tapGap - SystemClock.uptimeMillis()));
    }

    /** No other tap can join any more, unless one touched down in time and isn't known to be one yet. */
    private final Runnable tipDone = this::tipDone;

    private void tipDone() {
        if (tipTaps.count == 0) return;
        if (tipChecks > 0 || (touching && System.currentTimeMillis() - penDownAt < CLICK_MS)) work.postDelayed(tipDone, 20);
        else finish(tipTaps);
    }

    private boolean inRange, touching, arrivedHeld;
    private int lastButtons;
    private long pressAt, penDownAt;
    private boolean pressWhileTouching;
    private float penDownX, penDownY, penMaxMove;
    private int penTool;
    private int nearTool; // the end that is at the screen, hovering or touching
    /** What the latest pen stroke is made with: 0 the tip, 1 the eraser end, 2 the tip with the button held (for HostLog). */
    static volatile int strokeWith = 0;

    private final Runnable awayCheck = this::checkAway;
    private boolean leaving; // the pen has gone, maybe only for a moment
    private final Runnable eraserClose = this::eraserClose;

    private void eraserCame() {
        work.removeCallbacks(eraserClose);
        if (eraserMs <= 0) gesture("eraserNear", "Eraser end came near the screen");
        else work.postDelayed(eraserClose, eraserMs);
    }

    /** Held close long enough. Touching the screen meanwhile ends it: that's erasing. */
    private void eraserClose() {
        if (!inRange || touching || nearTool != MotionEvent.TOOL_TYPE_ERASER || !listener.noteInFront()) return;
        if (leaving) work.postDelayed(eraserClose, 20); // told apart from really leaving by checkAway
        else gesture("eraserNear", String.format(Locale.US, "Eraser end held close for %.2f s", eraserMs / 1000.0));
    }

    private void checkAway() {
        if (!inRange) return;
        if (keyed && touching && System.currentTimeMillis() - goneAt < 1000) { // its lift is still to come
            work.postDelayed(awayCheck, AWAY_MS);
            return;
        }
        if (keyed) touching = false; // or was missed: another app was in front
        work.removeCallbacks(eraserClose);
        inRange = false;
        arrivedHeld = false;
        lastButtons = 0;
        quickUsed(); // if it waited for the eraser end to go away
        if (listener.noteInFront()) gesture("away", "Pen left the screen");
    }

    // Android tells of the pen only while it touches the screen. The button, and the pen coming near and
    // leaving, are told by PenLog; once it has told of anything, those aren't taken from touches any more.
    private volatile boolean keyed = false;
    private long nearAt, goneAt, penUpAt;

    void penKey(String key, boolean down, long at) {
        Handler w = work;
        if (w != null) w.post(() -> penKeyed(key, down, at));
    }

    private void penKeyed(String key, boolean down, long at) {
        keyed = true;
        if (!"BTN_STYLUS".equals(key)) {
            if (!down) {
                goneAt = System.currentTimeMillis();
                leaving = true;
                work.removeCallbacks(awayCheck);
                work.postDelayed(awayCheck, AWAY_MS);
                return;
            }
            work.removeCallbacks(awayCheck);
            leaving = false;
            int end = "BTN_TOOL_RUBBER".equals(key) ? MotionEvent.TOOL_TYPE_ERASER : MotionEvent.TOOL_TYPE_STYLUS;
            boolean came = !inRange || nearTool != end;
            inRange = true;
            nearTool = end;
            if (end != MotionEvent.TOOL_TYPE_ERASER) work.removeCallbacks(eraserClose);
            nearAt = at;
            if (came && end == MotionEvent.TOOL_TYPE_ERASER && listener.noteInFront()) eraserCame();
            return;
        }
        Counter c = counter("button", new String[]{"btnClick1", "btnClick2", "btnClick3"},
                new String[]{"Stylus button press while hovering", "Stylus button double press while hovering",
                        "Stylus button triple press while hovering"});
        if (down) {
            if (lastButtons != 0) return;
            lastButtons = 1;
            pressAt = at;
            arrivedHeld = at - nearAt < HELD_MS;
            work.removeCallbacks(c.done); // another press has begun: it may join the ones before
            return;
        }
        if (lastButtons == 0) return;
        lastButtons = 0;
        // Used for erasing or selecting (the pen touched meanwhile), or held: not a press.
        boolean press = listener.noteInFront() && !arrivedHeld && !touching && penUpAt < pressAt && at - pressAt < PRESS_MS;
        arrivedHeld = false;
        if (press) hit(c, 0, 0, false);
        else if (c.count > 0) finish(c);
        if (quickMade) work.postDelayed(quickDone, QUICK_MS);
    }

    /**
     * Do this unless the touch was on the toolbar, its panels or MagWrite's windows: a tap there chooses
     * something, and a shortcut would change it again. They have noted the touch by the time this looks.
     */
    private void notOurs(long began, Runnable then) {
        work.postDelayed(() -> {
            if (!OwnTouches.has(began)) then.run();
        }, 50);
    }

    private long penBegan; // when the pen touched down (the event's own time)

    private final Runnable penHold = () -> {
        if (touching && penMaxMove < 2 * pxPerMm && !isUse() && !OwnTouches.has(penBegan)) {
            gesture("penHold", "Pen tip pressed and held still 1 s");
            penMaxMove = Float.MAX_VALUE; // not a tap any more
        }
    };

    // Quick use: tell once a stroke that began after setQuick(true) is finished on the page. NOTE's log
    // says that it was one (a tap on NOTE's buttons or our windows isn't); without the log, the pen lifting does.
    // That stroke is no gesture itself, or erasing with a tap would set off the pen tip's tap shortcut again.
    // The eraser end, or the tip with the button held: NOTE set their eraser when they came, and the tool to
    // go back to would replace it (and write), so it's told once they are gone.
    private volatile boolean quick = false;
    private volatile long quickSince = 0;
    private boolean quickMade = false;

    void setQuick(boolean on) {
        quickSince = System.currentTimeMillis();
        quick = on;
        Handler w = work;
        if (w != null) w.post(() -> quickMade = false);
    }

    /** The pen is down (or just lifted) for the one use a Quick use shortcut waits for. */
    private boolean isUse() {
        return quick && penDownAt >= quickSince;
    }

    /** NOTE recorded a stroke on the page (just before the pen lifts, or soon after). */
    void strokeMade() {
        Handler w = work;
        if (quick && w != null) w.post(this::quickStroke);
    }

    private void quickStroke() {
        if (!isUse()) return;
        quickMade = true;
        work.removeCallbacks(quickDone);
        if (!touching) work.postDelayed(quickDone, QUICK_MS); // else when the pen lifts
    }

    private final Runnable quickDone = this::quickUsed;

    private void quickUsed() {
        if (!quick || !quickMade || touching) return;
        if (inRange && (nearTool == MotionEvent.TOOL_TYPE_ERASER || lastButtons != 0)) return; // asked again when that ends
        quick = false;
        quickMade = false;
        gesture("used", "The tool was used once");
    }

    private void penEvent(MotionEvent ev, int a, int tool) {
        int b = ev.getButtonState() & (MotionEvent.BUTTON_STYLUS_PRIMARY | MotionEvent.BUTTON_STYLUS_SECONDARY);
        if (!keyed) {
            work.removeCallbacks(awayCheck);
            leaving = false;
            nearTool = tool;
        }
        if (!keyed && !inRange && a != MotionEvent.ACTION_HOVER_EXIT) {
            inRange = true;
            lastButtons = b;
            if (tool == MotionEvent.TOOL_TYPE_ERASER) eraserCame();
            if (b != 0) arrivedHeld = true;
        }
        float x = ev.getRawX(), y = ev.getRawY();
        long now = System.currentTimeMillis();
        if (a == MotionEvent.ACTION_DOWN) {
            touching = true;
            work.removeCallbacks(eraserClose);
            penDownAt = now;
            penBegan = ev.getDownTime();
            penDownX = x;
            penDownY = y;
            penMaxMove = 0;
            touchedSince = true;
            penDownInks = HostLog.inks;
            penTool = tool;
            strokeWith = tool == MotionEvent.TOOL_TYPE_ERASER ? 1 : b != 0 ? 2 : 0;
            work.postDelayed(penHold, PEN_HOLD_MS);
            work.removeCallbacks(quickDone); // the tool isn't changed during a stroke
        } else if (a == MotionEvent.ACTION_MOVE && touching) {
            penMaxMove = Math.max(penMaxMove, (float) Math.hypot(x - penDownX, y - penDownY));
        } else if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) {
            work.removeCallbacks(penHold);
            boolean tap = a == MotionEvent.ACTION_UP && now - penDownAt < CLICK_MS && penMaxMove < 2 * pxPerMm && !isUse()
                    && strokeWith != 2; // with the button held it erases or selects
            if (touching) listener.onPenUp(Math.round(x), Math.round(y));
            touching = false;
            penUpAt = now;
            if (quick && quickMade) work.postDelayed(quickDone, QUICK_MS);
            else if (quick && a == MotionEvent.ACTION_UP) {
                final long began = ev.getDownTime();
                work.postDelayed(() -> {
                    if (!HostLog.trailsSeen && !OwnTouches.has(began)) quickStroke();
                }, 300);
            }
            if (tap) {
                if (penTool == MotionEvent.TOOL_TYPE_ERASER) {
                    notOurs(ev.getDownTime(), () ->
                            hit(counter("eraser", new String[]{null, "eraserDouble", "eraserTriple"},
                                    new String[]{null, "Eraser end double tap", "Eraser end triple tap"}), x, y, true));
                } else {
                    // Not on the toolbar, its menus or MagWrite's windows (they have noted the touch by then).
                    final long began = ev.getDownTime();
                    final float downX = penDownX, downY = penDownY, moved = penMaxMove;
                    final int inks = penDownInks;
                    tipChecks++;
                    work.postDelayed(() -> {
                        tipChecks--;
                        if (!OwnTouches.has(began)) tipTap(began, downX, downY, moved, inks);
                    }, 50);
                }
            }
        }
        if (!keyed && b != lastButtons) {
            if (lastButtons == 0) {
                pressAt = now;
                pressWhileTouching = touching;
            } else if (b == 0) {
                if (arrivedHeld) arrivedHeld = false; // the held button let go: not a click
                else if (!pressWhileTouching && !touching && now - pressAt < CLICK_MS) {
                    hit(counter("button", new String[]{"btnClick1", "btnClick2", "btnClick3"},
                            new String[]{"Stylus button click while hovering", "Stylus button double press while hovering",
                                    "Stylus button triple press while hovering"}), 0, 0, false);
                }
            }
            lastButtons = b;
            if (b == 0 && quickMade) work.postDelayed(quickDone, QUICK_MS);
        }
        if (a == MotionEvent.ACTION_HOVER_EXIT) {
            leaving = true;
            work.postDelayed(awayCheck, AWAY_MS);
        }
    }

    // ---------------------------------------------------------------- fingers

    private long fDownAt;
    private long fBegan; // when the first finger touched down (the event's own time)
    private float fDownX, fDownY, fMaxMove;
    private int fMaxPointers;
    private boolean fDown;

    private final Runnable fingerHold = () -> {
        if (fDown && fMaxPointers == 1 && fMaxMove < 4 * pxPerMm && !OwnTouches.has(fBegan)) {
            gesture("fLong", "Finger long press");
            fMaxMove = Float.MAX_VALUE; // not a tap any more
        }
    };

    // Spread and pinch: the fingers' average distance from their center, compared with where it
    // started for this number of fingers. One per gesture.
    private int sPointers = 0;
    private float sStart = 0;
    private boolean sFired = false;

    private static float spreadOf(MotionEvent ev) {
        int n = ev.getPointerCount();
        float cx = 0, cy = 0;
        for (int i = 0; i < n; i++) { cx += ev.getX(i); cy += ev.getY(i); }
        cx /= n; cy /= n;
        float d = 0;
        for (int i = 0; i < n; i++) d += (float) Math.hypot(ev.getX(i) - cx, ev.getY(i) - cy);
        return d / n;
    }

    private void spreadEvent(MotionEvent ev, int a) {
        if (a == MotionEvent.ACTION_DOWN || a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) {
            sPointers = 0;
            sFired = false;
            return;
        }
        if (a == MotionEvent.ACTION_POINTER_UP) {
            sFired = true; // fingers lifting: no more in this gesture
            return;
        }
        int n = ev.getPointerCount();
        if (n < 2 || sFired) return;
        float sp = spreadOf(ev);
        if (n != sPointers) {
            sPointers = n;
            sStart = sp;
            return;
        }
        if (sStart <= 0) return;
        float min = 8 * pxPerMm;
        String g = null;
        if (sp > sStart * 1.35f && sp - sStart > min) g = n == 2 ? "f2Spread" : "f3Spread";
        else if (sp < sStart * 0.7f && sStart - sp > min) g = n == 2 ? "f2Pinch" : "f3Pinch";
        if (g == null) return;
        sFired = true;
        float cx = 0, cy = 0;
        for (int i = 0; i < n; i++) { cx += ev.getX(i); cy += ev.getY(i); }
        gesture(g, Math.round(cx / n) + "," + Math.round(cy / n));
    }

    private void fingerEvent(MotionEvent ev, int a) {
        long now = System.currentTimeMillis();
        spreadEvent(ev, a);
        switch (a) {
            case MotionEvent.ACTION_DOWN:
                fDown = true;
                fDownAt = now;
                fBegan = ev.getDownTime();
                fDownX = ev.getRawX();
                fDownY = ev.getRawY();
                fMaxMove = 0;
                fMaxPointers = 1;
                work.postDelayed(fingerHold, FINGER_HOLD_MS);
                break;
            case MotionEvent.ACTION_POINTER_DOWN:
                fMaxPointers = Math.max(fMaxPointers, ev.getPointerCount());
                work.removeCallbacks(fingerHold);
                break;
            case MotionEvent.ACTION_MOVE:
                fMaxMove = Math.max(fMaxMove, (float) Math.hypot(ev.getRawX() - fDownX, ev.getRawY() - fDownY));
                break;
            case MotionEvent.ACTION_UP: {
                fDown = false;
                work.removeCallbacks(fingerHold);
                boolean tap = now - fDownAt < CLICK_MS && fMaxMove < 4 * pxPerMm;
                if (tap) {
                    final int fingers = fMaxPointers;
                    final float downX = fDownX, downY = fDownY;
                    notOurs(fBegan, () -> fingerTap(fingers, downX, downY));
                }
                break;
            }
            case MotionEvent.ACTION_CANCEL:
                fDown = false;
                work.removeCallbacks(fingerHold);
                break;
            default:
        }
    }

    private void fingerTap(int fingers, float x, float y) {
        switch (fingers) {
            case 1:
                hit(counter("finger1", new String[]{"fTap1", "fTap2", "fTap3"},
                        new String[]{"Finger tap", "Finger double tap", "Finger triple tap"}), x, y, true);
                break;
            case 2:
                hit(counter("finger2", new String[]{"f2Tap", "f2Double"},
                        new String[]{"Two-finger tap", "Two-finger double tap"}), x, y, true);
                break;
            case 3:
                hit(counter("finger3", new String[]{null, "f3Double"}, new String[]{null, "Three-finger double tap"}), x, y, true);
                break;
            case 4:
                hit(counter("finger4", new String[]{null, "f4Double"}, new String[]{null, "Four-finger double tap"}), x, y, true);
                break;
            default:
        }
    }

    private void gesture(String g, String words) {
        if (TestRecorder.isActive()) TestRecorder.add("CAPTURE", g + " (" + words + ")");
        main.post(() -> listener.onGesture(g, words));
    }
}
