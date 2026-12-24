package com.sntoolbar;

import android.content.Context;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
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
 *   button while hovering: btnClick1/2/3, btnHold (2 s), arriveHeld (held as the pen comes near)
 *   button while writing:  btnStroke (reported when the stroke ends)
 *   pen tip:               penDouble, penTriple, penHold (still for 1 s)
 *   eraser end:            eraserNear, eraserDouble
 *   fingers:               fTap1/2/3, f2Tap, f2Double, f3Double, f4Double, fLong (1 s)
 *   away                   the pen left the screen's range (for "return to the previous tool")
 *   spread / pinch:        f2Spread, f2Pinch, f3Spread, f3Pinch (for MagWrite; words: "x,y" center)
 * Side bar gestures come from SideBarWatcher. What a gesture does is decided in JS.
 * Unofficial: an input monitor is a hidden Android feature for system apps; the plugin host runs
 * as the system user, so it may be allowed.
 */
final class CaptureMonitor {
    interface Listener {
        void onGesture(String gesture, String words);
        /** The pen left the screen at x, y (NOTE in front). */
        default void onPenUp(int x, int y) {}
        boolean noteInFront();
    }

    private static final long CLICK_MS = 400;       // press to release, for a click or tap
    private static final long MULTI_MS = 350;       // wait for another click or tap
    private static final long AWAY_MS = 120;        // hover exit with no pen event after it: out of range
    private static final long BTN_HOLD_MS = 2000;
    private static final long PEN_HOLD_MS = 1000;
    private static final long FINGER_HOLD_MS = 1000;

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
        if (pen) penEvent(ev, a, tool);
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
        if (c.count > 0 && now - c.lastAt < MULTI_MS + CLICK_MS && near) c.count++;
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
        if (n > 0 && c.ids[n - 1] != null) gesture(c.ids[n - 1], c.words[n - 1]);
    }

    // ---------------------------------------------------------------- pen

    private boolean inRange, touching, arrivedHeld, holdFiredFlag, btnInStroke;
    private int lastButtons;
    private long pressAt, penDownAt;
    private boolean pressWhileTouching;
    private float penDownX, penDownY, penMaxMove;
    private int penTool;
    /** What the latest pen stroke is made with: 0 the tip, 1 the eraser end, 2 the tip with the button held (for HostLog). */
    static volatile int strokeWith = 0;

    private final Runnable awayCheck = () -> {
        if (!inRange) return;
        inRange = false;
        arrivedHeld = false;
        gesture("away", "Pen left the screen");
    };

    private final Runnable btnHold = () -> {
        holdFiredFlag = true;
        gesture("btnHold", "Stylus button held 2 s while hovering");
    };

    private final Runnable penHold = () -> {
        if (touching && penMaxMove < 2 * pxPerMm) {
            gesture("penHold", "Pen tip pressed and held still 1 s");
            penMaxMove = Float.MAX_VALUE; // not a tap any more
        }
    };

    private void penEvent(MotionEvent ev, int a, int tool) {
        int b = ev.getButtonState() & (MotionEvent.BUTTON_STYLUS_PRIMARY | MotionEvent.BUTTON_STYLUS_SECONDARY);
        work.removeCallbacks(awayCheck);
        if (!inRange && a != MotionEvent.ACTION_HOVER_EXIT) {
            inRange = true;
            lastButtons = b;
            if (tool == MotionEvent.TOOL_TYPE_ERASER) gesture("eraserNear", "Eraser end came near the screen");
            if (b != 0) {
                arrivedHeld = true;
                gesture("arriveHeld", "Pen came near with the button held");
            }
        }
        float x = ev.getRawX(), y = ev.getRawY();
        long now = System.currentTimeMillis();
        if (a == MotionEvent.ACTION_DOWN) {
            touching = true;
            penDownAt = now;
            penDownX = x;
            penDownY = y;
            penMaxMove = 0;
            penTool = tool;
            strokeWith = tool == MotionEvent.TOOL_TYPE_ERASER ? 1 : b != 0 ? 2 : 0;
            btnInStroke = false;
            work.postDelayed(penHold, PEN_HOLD_MS);
        } else if (a == MotionEvent.ACTION_MOVE && touching) {
            penMaxMove = Math.max(penMaxMove, (float) Math.hypot(x - penDownX, y - penDownY));
        } else if (a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL) {
            work.removeCallbacks(penHold);
            boolean tap = a == MotionEvent.ACTION_UP && now - penDownAt < CLICK_MS && penMaxMove < 2 * pxPerMm;
            if (touching) listener.onPenUp(Math.round(x), Math.round(y));
            touching = false;
            if (btnInStroke) {
                btnInStroke = false;
                gesture("btnStroke", "Stylus button pressed while writing");
            }
            if (tap) {
                if (penTool == MotionEvent.TOOL_TYPE_ERASER) {
                    hit(counter("eraser", new String[]{null, "eraserDouble"}, new String[]{null, "Eraser end double tap"}), x, y, true);
                } else {
                    hit(counter("pen", new String[]{null, "penDouble", "penTriple"},
                            new String[]{null, "Pen tip double tap", "Pen tip triple tap"}), x, y, true);
                }
            }
        }
        if (b != lastButtons) {
            if (lastButtons == 0) {
                pressAt = now;
                pressWhileTouching = touching;
                holdFiredFlag = false;
                if (touching) btnInStroke = true;
                else if (!arrivedHeld) work.postDelayed(btnHold, BTN_HOLD_MS);
            } else if (b == 0) {
                work.removeCallbacks(btnHold);
                if (arrivedHeld) arrivedHeld = false; // the held button let go: not a click
                else if (!holdFiredFlag && !pressWhileTouching && !touching && now - pressAt < CLICK_MS) {
                    hit(counter("button", new String[]{"btnClick1", "btnClick2", "btnClick3"},
                            new String[]{"Stylus button click while hovering", "Stylus button double press while hovering",
                                    "Stylus button triple press while hovering"}), 0, 0, false);
                }
            }
            lastButtons = b;
        }
        if (a == MotionEvent.ACTION_HOVER_EXIT) work.postDelayed(awayCheck, AWAY_MS);
    }

    // ---------------------------------------------------------------- fingers

    private long fDownAt;
    private float fDownX, fDownY, fMaxMove;
    private int fMaxPointers;
    private boolean fDown;

    private final Runnable fingerHold = () -> {
        if (fDown && fMaxPointers == 1 && fMaxMove < 4 * pxPerMm) {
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
                if (!tap) break;
                switch (fMaxPointers) {
                    case 1:
                        hit(counter("finger1", new String[]{"fTap1", "fTap2", "fTap3"},
                                new String[]{"Finger tap", "Finger double tap", "Finger triple tap"}), fDownX, fDownY, true);
                        break;
                    case 2:
                        hit(counter("finger2", new String[]{"f2Tap", "f2Double"},
                                new String[]{"Two-finger tap", "Two-finger double tap"}), fDownX, fDownY, true);
                        break;
                    case 3:
                        hit(counter("finger3", new String[]{null, "f3Double"}, new String[]{null, "Three-finger double tap"}), fDownX, fDownY, true);
                        break;
                    case 4:
                        hit(counter("finger4", new String[]{null, "f4Double"}, new String[]{null, "Four-finger double tap"}), fDownX, fDownY, true);
                        break;
                    default:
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

    private void gesture(String g, String words) {
        if (TestRecorder.isActive()) TestRecorder.add("CAPTURE", g + " (" + words + ")");
        main.post(() -> listener.onGesture(g, words));
    }
}
