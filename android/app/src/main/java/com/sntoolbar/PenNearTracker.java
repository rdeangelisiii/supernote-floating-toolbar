package com.sntoolbar;

import android.os.Handler;
import android.view.MotionEvent;

/**
 * Tracks whether the pen is hovering over (or touching) one overlay window, so that window can
 * block ink only for strokes that start on it. Android sends HOVER_EXIT just before a touch
 * starts, so leaving is reported only after a short wait that a touch-down cancels.
 */
final class PenNearTracker {

    interface Callback {
        void onPenNear(boolean near);
    }

    private static final long RELEASE_MS = 250;

    private final Handler main;
    private final Callback callback;
    private boolean near = false;
    private boolean touching = false;
    private int events = 0;
    private final Runnable left = () -> set(false);

    PenNearTracker(Handler main, Callback callback) {
        this.main = main;
        this.callback = callback;
    }

    int eventCount() {
        return events;
    }

    private static boolean isPen(MotionEvent ev) {
        int tool = ev.getToolType(0);
        return tool == MotionEvent.TOOL_TYPE_STYLUS || tool == MotionEvent.TOOL_TYPE_ERASER;
    }

    private void set(boolean n) {
        if (near == n) return;
        near = n;
        callback.onPenNear(n);
    }

    /** Feed every hover event of the window. Returns true if it was the pen. */
    boolean onHover(MotionEvent ev) {
        if (!isPen(ev)) return false;
        events++;
        switch (ev.getActionMasked()) {
            case MotionEvent.ACTION_HOVER_ENTER:
            case MotionEvent.ACTION_HOVER_MOVE:
                main.removeCallbacks(left);
                set(true);
                break;
            case MotionEvent.ACTION_HOVER_EXIT:
                main.removeCallbacks(left);
                if (!touching) main.postDelayed(left, RELEASE_MS);
                break;
        }
        return true;
    }

    /** Feed every touch event of the window (ACTION_OUTSIDE excluded). */
    void onTouch(MotionEvent ev) {
        if (!isPen(ev)) return;
        switch (ev.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                // Keep the window's no-ink area on for the whole touch.
                touching = true;
                main.removeCallbacks(left);
                set(true);
                break;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
                if (!touching) return;
                touching = false;
                // Stay blocked while the pen hovers on; release if no hover follows.
                main.removeCallbacks(left);
                main.postDelayed(left, RELEASE_MS * 2);
                break;
        }
    }

    /** The window is going away: forget the pen without reporting. */
    void reset() {
        main.removeCallbacks(left);
        near = false;
        touching = false;
    }
}
