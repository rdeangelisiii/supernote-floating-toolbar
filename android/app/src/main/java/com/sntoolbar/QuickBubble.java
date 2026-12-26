package com.sntoolbar;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.Region;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;

import java.util.List;

/**
 * Quick Tap on its own (Settings > Quick Tap > Standalone button): the same clear circle as the toolbar's
 * button (QuickTapPad), with two small circles against its right side: a gear above, which opens Settings,
 * and a pull tab below, which drags it. It's a window of its own, so the toolbar can be off.
 *
 * Its place is the middle of the big circle on the screen, so that stays put when the size changes.
 * All of it is on the main thread.
 */
@SuppressLint("ViewConstructor")
final class QuickBubble extends View {
    interface Listener {
        /** The pen came to it or left: no ink on the page meanwhile, or a line begun here would go on there. */
        void onPen(boolean on);
        void onGear();
        void onDragStart();
        /** Dropped here (the middle of the big circle). */
        void onMoved(int x, int y);
        /** See QuickTapPad.Host.read. */
        void onQuickTap(int id, int taps, List<int[]> strokes);
    }

    private static final int NONE = 0, MAIN = 1, GEAR = 2, TAB = 3;
    private static final float[] SCALES = {0.8f, 1.0f, 1.25f}; // the toolbar's sizes
    private static final float MAIN_DP = 46;     // the toolbar's buttons
    private static final float SMALL = 0.55f;    // the small circles, next to the big one
    private static final double ANGLE = Math.toRadians(40); // above and below the big one's right side
    private static final float EXTRA_DP = 4;     // the small ones answer to a touch this much around them
    private static final float EDGE_DP = 3;      // kept from the screen's edges
    private static final long LONG_PRESS_MS = 500;

    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final WindowManager wm;
    private final float dp;
    private final Paint line = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint white = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint black = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final QuickTapPad pad;
    private final Region touchable = new Region();

    private int size = -1, moveMode = ToolbarView.MOVE_DRAG;
    private float big, small;    // the circles' radii
    private float outX, outY;    // from the big one's middle to the small ones'
    private float cx, cy;        // the big one's middle in the window
    private int viewW, viewH;

    private boolean shown = false;
    private WindowManager.LayoutParams params;
    private int atX = -1, atY = -1; // on the screen; -1: its usual place

    QuickBubble(Context ctx, WindowManager wm, Listener listener) {
        super(ctx);
        this.wm = wm;
        this.listener = listener;
        dp = getResources().getDisplayMetrics().density;
        line.setStyle(Paint.Style.STROKE);
        line.setStrokeCap(Paint.Cap.ROUND);
        line.setStrokeJoin(Paint.Join.ROUND);
        line.setColor(0xFF000000);
        white.setStyle(Paint.Style.FILL);
        white.setColor(0xFFFFFFFF);
        black.setStyle(Paint.Style.FILL);
        black.setColor(0xFF000000);
        text.setColor(0xFF000000);
        text.setTextAlign(Paint.Align.CENTER);
        pad = new QuickTapPad(main, dp * 160 / 25.4f, new QuickTapPad.Host() {
            @Override
            public void redraw() {
                invalidate();
            }

            @Override
            public void read(int id, int taps, List<int[]> strokes) {
                listener.onQuickTap(id, taps, strokes);
            }
        });
        setSize(1);
    }

    // ------------------------------------------------------------------ its window

    boolean isUp() {
        return shown;
    }

    /** x, y: the middle of the big circle on the screen, or -1 for its usual place. */
    void configure(int size, int moveMode, int x, int y) {
        this.moveMode = moveMode;
        boolean resized = size != this.size;
        if (resized) setSize(size);
        if (!dragging && (x != atX || y != atY)) {
            atX = x;
            atY = y;
            resized = true;
        }
        if (shown && resized) place();
    }

    @SuppressWarnings("deprecation")
    void show() {
        if (shown) return;
        params = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.TOP | Gravity.START;
        toScreen();
        try {
            wm.addView(this, params);
            shown = true;
        } catch (Exception e) {
            Log.e("FloatingToolbar", "could not show the Quick Tap button: " + e);
        }
    }

    void hide() {
        if (!shown) return;
        shown = false;
        main.removeCallbacks(startDrag);
        main.removeCallbacks(applyMove);
        main.removeCallbacks(penGone);
        moveQueued = false;
        dragging = false;
        touching = NONE;
        pad.clear();
        if (isFast) fastOff.run();
        setPen(false);
        try {
            wm.removeView(this);
        } catch (Exception e) {
            Log.w("FloatingToolbar", "remove the Quick Tap button: " + e);
        }
    }

    /** All of it on the screen, for panels and messages that open beside it. */
    Rect rect() {
        return new Rect(params.x, params.y, params.x + viewW, params.y + viewH);
    }

    private int[] screen() {
        DisplayMetrics m = new DisplayMetrics();
        wm.getDefaultDisplay().getRealMetrics(m);
        return new int[]{m.widthPixels, m.heightPixels};
    }

    /** The window's place for atX, atY, with every circle kept on the screen. */
    private void toScreen() {
        int[] s = screen();
        float edge = EDGE_DP * dp;
        float left = big + edge, right = s[0] - outX - small - edge;
        float upDown = Math.max(big, outY + small) + edge;
        float x = atX < 0 ? right - 24 * dp : atX, y = atY < 0 ? s[1] * 0.25f : atY;
        x = Math.max(left, Math.min(right, x));
        y = Math.max(upDown, Math.min(s[1] - upDown, y));
        params.x = Math.round(x - cx);
        params.y = Math.round(y - cy);
    }

    private void place() {
        toScreen();
        try {
            wm.updateViewLayout(this, params);
        } catch (Exception e) {
            Log.w("FloatingToolbar", "move the Quick Tap button: " + e);
        }
    }

    @Override
    protected void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        if (shown) place(); // the screen was turned
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        TouchRegion.limit(this, touchable); // each time: it's a new window
    }

    // ------------------------------------------------------------------ its look

    private void setSize(int level) {
        size = Math.max(0, Math.min(2, level));
        big = MAIN_DP * dp * SCALES[size] / 2;
        small = big * SMALL;
        outX = (float) Math.cos(ANGLE) * (big + small);
        outY = (float) Math.sin(ANGLE) * (big + small);
        float room = EXTRA_DP * dp;
        cx = big + room;
        cy = Math.max(big, outY + small) + room;
        viewW = (int) Math.ceil(cx + outX + small + room);
        viewH = (int) Math.ceil(2 * cy);
        Region all = new Region(0, 0, viewW, viewH), r = new Region();
        add(r, all, cx, cy, big + dp);
        add(r, all, cx + outX, cy - outY, small + room);
        add(r, all, cx + outX, cy + outY, small + room);
        synchronized (touchable) {
            touchable.set(r);
        }
        pad.clear();
        requestLayout();
        invalidate();
    }

    private static void add(Region to, Region all, float x, float y, float r) {
        android.graphics.Path p = new android.graphics.Path();
        p.addCircle(x, y, r, android.graphics.Path.Direction.CW);
        Region c = new Region();
        c.setPath(p, all);
        to.op(c, Region.Op.UNION);
    }

    @Override
    protected void onMeasure(int w, int h) {
        setMeasuredDimension(viewW, viewH);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        float width = (dragging ? 3f : 1.5f) * dp;
        float sx = cx + outX, gy = cy - outY, ty = cy + outY;
        line.setStrokeWidth(width);
        for (float y : new float[]{gy, ty}) {
            canvas.drawCircle(sx, y, small, white);
            canvas.drawCircle(sx, y, small, line);
        }
        canvas.drawCircle(cx, cy, big, white);
        canvas.drawCircle(cx, cy, big, line);
        ToolbarView.gear(canvas, sx, gy, small * 1.25f, 1.2f * dp, line);
        ToolbarView.moveArrows(canvas, sx, ty, big * 1.4f, 1.4f * dp, line, black);
        pad.draw(canvas, cx, cy, big, 2 * dp, line, text);
    }

    /** JS has dealt with what was read. known: it was something (else a "?" shows for a moment). */
    void quickDone(int id, boolean known) {
        pad.done(id, known);
    }

    // ------------------------------------------------------------------ the pen and fingers

    private int touching = NONE; // where the touch began
    private boolean penTouch = false, moved = false, dragging = false;
    private float downRawX, downRawY;
    private int downAtX, downAtY;
    private boolean penOn = false;
    private final Runnable penGone = () -> setPen(false);
    private boolean isFast = false;
    private final Runnable fastOff = this::slow;
    private boolean moveQueued = false;
    private final Runnable applyMove = () -> {
        moveQueued = false;
        if (shown) place();
    };
    private final Runnable startDrag = this::beginDrag;

    private int at(float x, float y) {
        if (Math.hypot(x - cx, y - cy) <= big + dp) return MAIN;
        float r = small + EXTRA_DP * dp;
        if (Math.hypot(x - cx - outX, y - cy + outY) <= r) return GEAR;
        if (Math.hypot(x - cx - outX, y - cy - outY) <= r) return TAB;
        return NONE;
    }

    private void setPen(boolean on) {
        main.removeCallbacks(penGone);
        if (penOn == on) return;
        penOn = on;
        listener.onPen(on);
    }

    /** The e-ink screen's fast updates, for this long unless it's called again. */
    private void fast(long ms) {
        main.removeCallbacks(fastOff);
        EinkFast.set(getContext(), true);
        isFast = true;
        main.postDelayed(fastOff, ms);
    }

    private void slow() {
        main.removeCallbacks(fastOff);
        isFast = false;
        if (!EinkFast.magNeeds) EinkFast.set(getContext(), false);
    }

    private static boolean isPen(int tool) {
        return tool == MotionEvent.TOOL_TYPE_STYLUS || tool == MotionEvent.TOOL_TYPE_ERASER;
    }

    @Override
    public boolean onHoverEvent(MotionEvent ev) {
        if (!isPen(ev.getToolType(0))) return super.onHoverEvent(ev);
        int a = ev.getActionMasked();
        if (a == MotionEvent.ACTION_HOVER_ENTER || a == MotionEvent.ACTION_HOVER_MOVE) {
            int over = at(ev.getX(), ev.getY());
            if (over == MAIN) fast(1500);
            setPen(over != NONE);
        } else if (a == MotionEvent.ACTION_HOVER_EXIT && penOn && touching == NONE) {
            // A touch follows this at once, if the pen came down: wait before letting go.
            main.removeCallbacks(penGone);
            main.postDelayed(penGone, 250);
        }
        return true;
    }

    private void beginDrag() {
        dragging = true;
        moved = true;
        fast(3000);
        invalidate();
        listener.onDragStart();
    }

    private void drag(float dx, float dy) {
        int[] s = screen();
        atX = Math.max(0, Math.min(s[0], downAtX + Math.round(dx)));
        atY = Math.max(0, Math.min(s[1], downAtY + Math.round(dy)));
        fast(3000);
        if (moveQueued) return; // only the latest place is drawn
        moveQueued = true;
        main.post(applyMove);
    }

    private void endDrag() {
        dragging = false;
        main.removeCallbacks(applyMove);
        moveQueued = false;
        place();
        atX = Math.round(params.x + cx); // where it could go, not past the edge
        atY = Math.round(params.y + cy);
        slow();
        invalidate();
        listener.onMoved(atX, atY);
    }

    @SuppressLint("ClickableViewAccessibility")
    @Override
    public boolean onTouchEvent(MotionEvent ev) {
        OwnTouches.note(ev);
        int a = ev.getActionMasked(), tool = ev.getToolType(0);
        if (a == MotionEvent.ACTION_DOWN) {
            touching = at(ev.getX(), ev.getY());
            penTouch = isPen(tool);
            moved = false;
            dragging = false;
            downRawX = ev.getRawX();
            downRawY = ev.getRawY();
            downAtX = Math.round(params.x + cx);
            downAtY = Math.round(params.y + cy);
            if (penTouch) setPen(true);
            if (tool == MotionEvent.TOOL_TYPE_ERASER) {
                touching = NONE;
            } else if (penTouch && touching == GEAR) {
                touching = NONE; // done as the pen comes down; its lift must not do it again
                listener.onGear();
            } else if (penTouch && touching == MAIN) {
                requestUnbufferedDispatch(ev); // points as they come, not once per screen update
                fast(10000);
                pad.touch(ev, cx, cy);
            } else if (!penTouch && touching != NONE && touching != TAB && moveMode == ToolbarView.MOVE_LONG_PRESS) {
                main.postDelayed(startDrag, LONG_PRESS_MS);
            }
            return true;
        }
        boolean over = a == MotionEvent.ACTION_UP || a == MotionEvent.ACTION_CANCEL;
        if (penTouch && touching == MAIN) {
            pad.touch(ev, cx, cy);
            if (over) fast(1500);
        } else if (a == MotionEvent.ACTION_MOVE && touching != NONE) {
            float dx = ev.getRawX() - downRawX, dy = ev.getRawY() - downRawY;
            if (dragging) {
                drag(dx, dy);
            } else if (!moved && Math.hypot(dx, dy) > (penTouch ? 6 : 12) * dp) {
                moved = true;
                main.removeCallbacks(startDrag);
                // The tab always drags it; the rest as the toolbar does (Moving the toolbar).
                if (touching == TAB || moveMode == ToolbarView.MOVE_DRAG) {
                    beginDrag();
                    drag(dx, dy);
                }
            }
        } else if (over) {
            main.removeCallbacks(startDrag);
            if (dragging) endDrag();
            else if (a == MotionEvent.ACTION_UP && !moved && touching == GEAR && at(ev.getX(), ev.getY()) == GEAR) listener.onGear();
        }
        if (over) {
            touching = NONE;
            if (penTouch) {
                // The pen usually hovers on over it after lifting; if not, let go.
                main.removeCallbacks(penGone);
                main.postDelayed(penGone, 500);
            }
        }
        return true;
    }
}
