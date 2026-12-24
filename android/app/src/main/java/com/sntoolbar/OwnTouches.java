package com.sntoolbar;

import android.view.MotionEvent;

/**
 * The latest touches that began on the plugin's own windows. Supernote's page listener reports those
 * too, as if they were on the page; a touch is recognized by the moment it began.
 */
final class OwnTouches {
    private static final long[] began = new long[16];
    private static int next = 0;

    private OwnTouches() {}

    /** Call with every touch event a window of ours gets. */
    static synchronized void note(MotionEvent ev) {
        if (ev.getActionMasked() != MotionEvent.ACTION_DOWN) return;
        began[next] = ev.getDownTime();
        next = (next + 1) % began.length;
    }

    static synchronized boolean has(long downTime) {
        for (long t : began) if (t != 0 && Math.abs(t - downTime) <= 12) return true;
        return false;
    }
}
