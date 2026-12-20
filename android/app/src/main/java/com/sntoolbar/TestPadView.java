package com.sntoolbar;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.ReactContext;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Test menu: a blank pad that reads every raw event Android gives it (touch, hover, stylus button,
 * keys) and describes it in plain words for the readout ("Pen tap", "Finger dragging", ...).
 * What it can't name is still reported, marked unknown, with the raw values. While recording, each
 * raw event also goes to TestRecorder. Marks on the pad are drawn by the pad only, never saved.
 *
 * Sends "ftTest" events to JS, at most every FLUSH_MS: {status, lines: [{t, text, cat, unknown}]}.
 */
public class TestPadView extends View {
    static TestPadView current; // the pad on screen, for Clear

    private static final long FLUSH_MS = 200;
    private static final long TAP_MS = 400;        // a touch shorter than this, that barely moves, is a tap
    private static final long LONG_PRESS_MS = 500;
    private static final long MULTI_TAP_MS = 400;  // taps closer together than this count as one multi-tap
    private static final long HOVER_EXIT_WAIT_MS = 80; // a hover exit right before a touch isn't "moved away"

    private final float pxPerMm;
    private final Handler main = new Handler(Looper.getMainLooper());

    // Marks drawn on the pad.
    private static final int MAX_MARKS = 60;
    private final List<Path> penMarks = new ArrayList<>();
    private final List<Path> fingerMarks = new ArrayList<>();
    private final List<float[]> dots = new ArrayList<>(); // x, y, radius
    private Path livePath;
    private boolean liveIsPen;
    private final Paint penPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint fingerPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint dotPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint border = new Paint(Paint.ANTI_ALIAS_FLAG);

    // What is happening now.
    private boolean touching = false;
    private int touchTool = 0;
    private long touchStart;
    private float startX, startY, lastX, lastY, pathLen, maxPressure, lastPressure;
    private int maxPointers, fingersDown, touchMoves, buttonsDuring;
    private boolean hovering = false;
    private long hoverStart, lastPenUp;
    private int hoverMoves;
    private float distance = -1;
    private int buttons = 0;
    private int lastTool = 0;

    // Finger multi-tap.
    private long lastTapAt;
    private float lastTapX, lastTapY;
    private int lastTapFingers, tapRun;

    // Lines waiting for the next flush.
    private final List<WritableMap> pending = new ArrayList<>();
    private boolean flushQueued = false;
    private boolean statusDirty = true;

    public TestPadView(Context context) {
        super(context);
        pxPerMm = context.getResources().getDisplayMetrics().xdpi / 25.4f;
        float dp = context.getResources().getDisplayMetrics().density;
        penPaint.setStyle(Paint.Style.STROKE);
        penPaint.setStrokeWidth(2 * dp);
        penPaint.setColor(Color.BLACK);
        penPaint.setStrokeCap(Paint.Cap.ROUND);
        fingerPaint.setStyle(Paint.Style.STROKE);
        fingerPaint.setStrokeWidth(6 * dp);
        fingerPaint.setColor(Color.rgb(170, 170, 170));
        fingerPaint.setStrokeCap(Paint.Cap.ROUND);
        dotPaint.setColor(Color.rgb(90, 90, 90));
        border.setStyle(Paint.Style.STROKE);
        border.setStrokeWidth(1.5f * dp);
        border.setColor(Color.BLACK);
        setBackgroundColor(Color.WHITE);
        setFocusable(true);
        setFocusableInTouchMode(true);
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        current = this;
        requestFocus();
        statusDirty = true;
        queueFlush();
    }

    @Override
    protected void onDetachedFromWindow() {
        if (current == this) current = null;
        main.removeCallbacksAndMessages(null);
        super.onDetachedFromWindow();
    }

    void clear() {
        penMarks.clear();
        fingerMarks.clear();
        dots.clear();
        livePath = null;
        invalidate();
    }

    // ---------------------------------------------------------------- drawing

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        canvas.drawRect(0, 0, getWidth(), getHeight(), border);
        for (Path p : fingerMarks) canvas.drawPath(p, fingerPaint);
        for (Path p : penMarks) canvas.drawPath(p, penPaint);
        for (float[] d : dots) canvas.drawCircle(d[0], d[1], d[2], dotPaint);
        if (livePath != null) canvas.drawPath(livePath, liveIsPen ? penPaint : fingerPaint);
    }

    private void keep(List<Path> list, Path p) {
        list.add(p);
        if (list.size() > MAX_MARKS) list.remove(0);
    }

    private void dot(float x, float y, float r) {
        dots.add(new float[]{x, y, r});
        if (dots.size() > MAX_MARKS) dots.remove(0);
    }

    // ---------------------------------------------------------------- words

    private static String toolName(int t) {
        switch (t) {
            case MotionEvent.TOOL_TYPE_FINGER: return "finger";
            case MotionEvent.TOOL_TYPE_STYLUS: return "pen";
            case MotionEvent.TOOL_TYPE_ERASER: return "pen eraser end";
            case MotionEvent.TOOL_TYPE_MOUSE: return "mouse";
            default: return "unknown tool " + t;
        }
    }

    private static boolean isPen(int t) {
        return t == MotionEvent.TOOL_TYPE_STYLUS || t == MotionEvent.TOOL_TYPE_ERASER;
    }

    private static String buttonsText(int b) {
        if (b == 0) return "none";
        StringBuilder s = new StringBuilder();
        if ((b & MotionEvent.BUTTON_STYLUS_PRIMARY) != 0) s.append("stylus primary, ");
        if ((b & MotionEvent.BUTTON_STYLUS_SECONDARY) != 0) s.append("stylus secondary, ");
        if ((b & MotionEvent.BUTTON_PRIMARY) != 0) s.append("primary, ");
        if ((b & MotionEvent.BUTTON_SECONDARY) != 0) s.append("secondary, ");
        if ((b & MotionEvent.BUTTON_TERTIARY) != 0) s.append("tertiary, ");
        return s.toString() + "0x" + Integer.toHexString(b);
    }

    private String cm(float px) {
        float mm = px / pxPerMm;
        return mm < 10 ? String.format(Locale.US, "%.0f mm", mm) : String.format(Locale.US, "%.1f cm", mm / 10);
    }

    private static String secs(long ms) {
        return String.format(Locale.US, "%.1f s", ms / 1000.0);
    }

    private static String pressureWord(float p) {
        return p < 0.3f ? "light" : p < 0.65f ? "medium" : "firm";
    }

    private void line(String text, String cat, boolean unknown) {
        WritableMap m = Arguments.createMap();
        m.putDouble("t", System.currentTimeMillis());
        m.putString("text", text);
        m.putString("cat", cat);
        m.putBoolean("unknown", unknown);
        pending.add(m);
        queueFlush();
    }

    private String status() {
        String pen;
        if (touching && isPen(touchTool)) pen = "touching the pad (" + pressureWord(lastPressure) + " pressure)";
        else if (hovering) pen = "hovering over the pad" + (distance > 0 ? String.format(Locale.US, ", distance %.1f (units unknown)", distance) : "");
        else pen = "not over the pad";
        String end = lastTool == MotionEvent.TOOL_TYPE_ERASER ? "eraser end" : "tip";
        return "Pen: " + pen + " · Button: " + (buttons == 0 ? "up" : "held (" + buttonsText(buttons) + ")")
                + " · Pen end: " + end + " · Fingers on the pad: " + fingersDown;
    }

    private void queueFlush() {
        if (flushQueued) return;
        flushQueued = true;
        main.postDelayed(this::flush, FLUSH_MS);
    }

    private void flush() {
        flushQueued = false;
        if (pending.isEmpty() && !statusDirty) return;
        WritableMap m = Arguments.createMap();
        m.putString("status", status());
        WritableArray a = Arguments.createArray();
        for (WritableMap l : pending) a.pushMap(l);
        pending.clear();
        statusDirty = false;
        m.putArray("lines", a);
        try {
            ((ReactContext) getContext()).getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class).emit("ftTest", m);
        } catch (Exception ignored) {
        }
    }

    private int recMoves, recButtons = -1, recTool = -1;

    /** Recording: every change, but only every 25th plain move (the pen hovers a lot). */
    private void record(MotionEvent ev) {
        if (!TestRecorder.isActive()) return;
        int am = ev.getActionMasked(), tb = ev.getButtonState(), tt = ev.getToolType(0);
        boolean move = am == MotionEvent.ACTION_MOVE || am == MotionEvent.ACTION_HOVER_MOVE;
        if (move && tb == recButtons && tt == recTool && (++recMoves % 25) != 0) return;
        recButtons = tb;
        recTool = tt;
        StringBuilder s = new StringBuilder(MotionEvent.actionToString(ev.getAction()));
        s.append(" pointers=").append(ev.getPointerCount());
        for (int i = 0; i < ev.getPointerCount(); i++) {
            s.append(String.format(Locale.US, " [id=%d tool=%s x=%.1f y=%.1f p=%.3f dist=%.2f tilt=%.2f]",
                    ev.getPointerId(i), toolName(ev.getToolType(i)), ev.getX(i), ev.getY(i), ev.getPressure(i),
                    ev.getAxisValue(MotionEvent.AXIS_DISTANCE, i), ev.getAxisValue(MotionEvent.AXIS_TILT, i)));
        }
        s.append(" buttons=0x").append(Integer.toHexString(ev.getButtonState()));
        s.append(" source=0x").append(Integer.toHexString(ev.getSource()));
        s.append(" device=").append(ev.getDeviceId());
        s.append(" flags=0x").append(Integer.toHexString(ev.getFlags()));
        s.append(" meta=0x").append(Integer.toHexString(ev.getMetaState()));
        TestRecorder.add("PAD", s.toString());
    }

    /** The stylus button state changed (on any event). */
    private void checkButtons(MotionEvent ev) {
        int b = ev.getButtonState();
        if (b == buttons) return;
        int was = buttons;
        buttons = b;
        statusDirty = true;
        String where = touching ? "while touching the pad" : hovering ? "while hovering" : "";
        if (b != 0 && was == 0) line("Stylus button pressed " + where + " (" + buttonsText(b) + ")", "button", false);
        else if (b == 0) line("Stylus button released " + where, "button", false);
        else line("Button state changed to " + buttonsText(b) + " " + where, "button", false);
    }

    // ---------------------------------------------------------------- hover

    private final Runnable hoverLeft = () -> {
        if (hovering) return;
        line("Pen moved away from the pad (hovered " + secs(System.currentTimeMillis() - hoverStart) + ", "
                + hoverMoves + " hover moves)", "proximity", false);
    };

    @Override
    public boolean onHoverEvent(MotionEvent ev) {
        record(ev);
        int tool = ev.getToolType(0);
        if (tool != lastTool) { lastTool = tool; statusDirty = true; }
        checkButtons(ev);
        float dist = ev.getAxisValue(MotionEvent.AXIS_DISTANCE);
        if (dist != distance) { distance = dist; statusDirty = true; }
        switch (ev.getActionMasked()) {
            case MotionEvent.ACTION_HOVER_ENTER:
                main.removeCallbacks(hoverLeft);
                boolean wasHovering = hovering;
                hovering = true;
                statusDirty = true;
                // Android re-enters hover after every pen lift: only a real approach gets a line.
                if (!wasHovering && System.currentTimeMillis() - lastPenUp > 300) {
                    hoverStart = System.currentTimeMillis();
                    hoverMoves = 0;
                    line("Pen came near the pad (hovering, " + toolName(tool) + ")"
                            + (dist > 0 ? String.format(Locale.US, ", distance %.1f", dist) : ""), "proximity", false);
                }
                break;
            case MotionEvent.ACTION_HOVER_MOVE:
                if (!hovering) {
                    hovering = true;
                    hoverStart = System.currentTimeMillis();
                    hoverMoves = 0;
                    statusDirty = true;
                }
                hoverMoves++;
                break;
            case MotionEvent.ACTION_HOVER_EXIT:
                hovering = false;
                statusDirty = true;
                main.postDelayed(hoverLeft, HOVER_EXIT_WAIT_MS);
                break;
            default:
                line("? Unknown hover event: " + MotionEvent.actionToString(ev.getAction()) + ", " + toolName(tool)
                        + ", buttons " + buttonsText(ev.getButtonState()), "unknown", true);
        }
        queueFlush();
        return true;
    }

    @Override
    public boolean onGenericMotionEvent(MotionEvent ev) {
        int a = ev.getActionMasked();
        if (a == MotionEvent.ACTION_HOVER_ENTER || a == MotionEvent.ACTION_HOVER_MOVE || a == MotionEvent.ACTION_HOVER_EXIT) {
            return onHoverEvent(ev);
        }
        record(ev);
        checkButtons(ev);
        if (a == MotionEvent.ACTION_BUTTON_PRESS) {
            line("Button press event: " + buttonsText(ev.getActionButton()) + " (" + toolName(ev.getToolType(0)) + ")", "button", false);
        } else if (a == MotionEvent.ACTION_BUTTON_RELEASE) {
            line("Button release event: " + buttonsText(ev.getActionButton()) + " (" + toolName(ev.getToolType(0)) + ")", "button", false);
        } else {
            line("? Unknown motion: " + MotionEvent.actionToString(ev.getAction()) + ", " + toolName(ev.getToolType(0))
                    + ", source 0x" + Integer.toHexString(ev.getSource()) + ", buttons " + buttonsText(ev.getButtonState()), "unknown", true);
        }
        return true;
    }

    // ---------------------------------------------------------------- touch

    @Override
    public boolean onTouchEvent(MotionEvent ev) {
        record(ev);
        int a = ev.getActionMasked();
        int tool = ev.getToolType(ev.getActionIndex());
        if (tool != lastTool && isPen(tool)) { lastTool = tool; statusDirty = true; }
        checkButtons(ev);
        float x = ev.getX(), y = ev.getY();
        switch (a) {
            case MotionEvent.ACTION_DOWN:
                if (getParent() != null) getParent().requestDisallowInterceptTouchEvent(true); // no scrolling
                requestFocus();
                main.removeCallbacks(hoverLeft);
                touching = true;
                touchTool = tool;
                touchStart = System.currentTimeMillis();
                startX = lastX = x;
                startY = lastY = y;
                pathLen = 0;
                touchMoves = 0;
                maxPointers = 1;
                fingersDown = tool == MotionEvent.TOOL_TYPE_FINGER ? 1 : 0;
                maxPressure = lastPressure = ev.getPressure();
                buttonsDuring = ev.getButtonState();
                livePath = new Path();
                livePath.moveTo(x, y);
                liveIsPen = isPen(tool);
                if (hovering && isPen(tool)) hovering = false; // touched down from hover
                if (!isPen(tool) && tool != MotionEvent.TOOL_TYPE_FINGER) {
                    line("? Unknown touch began: " + toolName(tool) + ", source 0x" + Integer.toHexString(ev.getSource())
                            + ", buttons " + buttonsText(ev.getButtonState()), "unknown", true);
                }
                statusDirty = true;
                break;
            case MotionEvent.ACTION_POINTER_DOWN:
                maxPointers = Math.max(maxPointers, ev.getPointerCount());
                if (tool == MotionEvent.TOOL_TYPE_FINGER) fingersDown++;
                if (isPen(tool) != isPen(touchTool)) {
                    line((isPen(tool) ? "Pen" : "A finger") + " touched the pad while "
                            + (isPen(touchTool) ? "the pen" : "a finger") + " was already on it", isPen(tool) ? "pen" : "finger", false);
                }
                statusDirty = true;
                break;
            case MotionEvent.ACTION_POINTER_UP:
                if (tool == MotionEvent.TOOL_TYPE_FINGER) fingersDown = Math.max(0, fingersDown - 1);
                statusDirty = true;
                break;
            case MotionEvent.ACTION_MOVE:
                touchMoves++;
                for (int h = 0; h < ev.getHistorySize(); h++) {
                    float hx = ev.getHistoricalX(h), hy = ev.getHistoricalY(h);
                    pathLen += (float) Math.hypot(hx - lastX, hy - lastY);
                    lastX = hx;
                    lastY = hy;
                    if (livePath != null) livePath.lineTo(hx, hy);
                }
                pathLen += (float) Math.hypot(x - lastX, y - lastY);
                lastX = x;
                lastY = y;
                if (livePath != null) livePath.lineTo(x, y);
                lastPressure = ev.getPressure();
                maxPressure = Math.max(maxPressure, lastPressure);
                buttonsDuring |= ev.getButtonState();
                invalidate();
                break;
            case MotionEvent.ACTION_UP:
                fingersDown = 0;
                touching = false;
                if (isPen(touchTool)) lastPenUp = System.currentTimeMillis();
                touchEnded(x, y);
                statusDirty = true;
                break;
            case MotionEvent.ACTION_CANCEL:
                fingersDown = 0;
                touching = false;
                livePath = null;
                line("Touch was cancelled by the system (" + toolName(touchTool) + ")", isPen(touchTool) ? "pen" : "finger", false);
                invalidate();
                statusDirty = true;
                break;
            default:
                line("? Unknown touch event: " + MotionEvent.actionToString(ev.getAction()) + ", " + toolName(tool), "unknown", true);
        }
        queueFlush();
        return true;
    }

    /** Name the touch that just ended. */
    private void touchEnded(float x, float y) {
        long dur = System.currentTimeMillis() - touchStart;
        boolean still = Math.hypot(x - startX, y - startY) < 3 * pxPerMm && pathLen < 5 * pxPerMm;
        String button = buttonsDuring != 0 ? ", stylus button held (" + buttonsText(buttonsDuring) + ")" : "";
        if (isPen(touchTool)) {
            String who = touchTool == MotionEvent.TOOL_TYPE_ERASER ? "Pen eraser end" : "Pen";
            if (still && dur < TAP_MS) {
                line(who + " tap on the pad (" + pressureWord(maxPressure) + ", " + secs(dur) + button + ")", "pen", false);
                dot(x, y, 3 * getResources().getDisplayMetrics().density);
                livePath = null;
            } else if (still) {
                line(who + " pressed and held still for " + secs(dur) + " (" + pressureWord(maxPressure) + button + ")", "pen", false);
                dot(x, y, 5 * getResources().getDisplayMetrics().density);
                livePath = null;
            } else {
                line((touchTool == MotionEvent.TOOL_TYPE_ERASER ? "Pen eraser end rubbing" : "Pen drawing")
                        + ": a stroke of about " + cm(pathLen) + ", " + secs(dur) + " (" + pressureWord(maxPressure)
                        + " pressure" + button + ")", "pen", false);
                if (livePath != null) keep(penMarks, livePath);
                livePath = null;
            }
        } else if (touchTool == MotionEvent.TOOL_TYPE_FINGER) {
            int n = maxPointers;
            String fingers = n == 1 ? "Finger" : n + "-finger";
            if (still && dur < LONG_PRESS_MS) {
                long now = System.currentTimeMillis();
                boolean again = now - lastTapAt < MULTI_TAP_MS + dur && lastTapFingers == n
                        && Math.hypot(x - lastTapX, y - lastTapY) < 10 * pxPerMm;
                tapRun = again ? tapRun + 1 : 1;
                lastTapAt = now;
                lastTapX = x;
                lastTapY = y;
                lastTapFingers = n;
                String kind = tapRun == 1 ? "tap" : tapRun == 2 ? "double tap" : tapRun == 3 ? "triple tap" : tapRun + " taps in a row";
                line(fingers + " " + kind + " (" + secs(dur) + ")", "finger", false);
                dot(x, y, 8 * getResources().getDisplayMetrics().density);
                livePath = null;
            } else if (still) {
                tapRun = 0;
                line(fingers + " long press (" + secs(dur) + ")", "finger", false);
                dot(x, y, 11 * getResources().getDisplayMetrics().density);
                livePath = null;
            } else {
                tapRun = 0;
                line(fingers + (n == 1 ? " dragging" : " drag") + " across the pad: about " + cm(pathLen) + " in " + secs(dur), "finger", false);
                if (livePath != null) keep(fingerMarks, livePath);
                livePath = null;
            }
        } else {
            line("? Unknown touch ended: " + toolName(touchTool) + ", moved about " + cm(pathLen) + " in " + secs(dur)
                    + ", buttons " + buttonsText(buttonsDuring), "unknown", true);
            livePath = null;
        }
        invalidate();
    }

    // ---------------------------------------------------------------- keys

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        key(event, "pressed");
        return true;
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent event) {
        key(event, "released");
        return true;
    }

    private void key(KeyEvent e, String what) {
        if (TestRecorder.isActive()) {
            TestRecorder.add("PAD", "KEY " + what + " code=" + e.getKeyCode() + " (" + KeyEvent.keyCodeToString(e.getKeyCode())
                    + ") scan=" + e.getScanCode() + " repeat=" + e.getRepeatCount() + " source=0x" + Integer.toHexString(e.getSource())
                    + " device=" + e.getDeviceId() + " meta=0x" + Integer.toHexString(e.getMetaState()));
        }
        if (e.getRepeatCount() > 0) return;
        line("? Key " + what + ": " + KeyEvent.keyCodeToString(e.getKeyCode()) + " (code " + e.getKeyCode()
                + ", scan " + e.getScanCode() + ")", "unknown", true);
    }
}
