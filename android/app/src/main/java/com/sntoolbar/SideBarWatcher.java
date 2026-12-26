package com.sntoolbar;

import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Capture: the side bars, left and right. Their touches never reach the plugin as events; they show in
 * the system log. A key is down while a finger is on a bar (301 left, 310 right), and the system's
 * GestureService tells where the finger is (type 1 left, 2 right; the position gets smaller upwards,
 * about 237 to 0). Told apart in recordings by what Supernote does: a swipe up on type 2 refreshes the
 * screen (its right bar), and NOTE takes type 1 for its left one. Each touch is named sbL… or sbR…:
 * Tap, Double, Two (a double tap with two fingers), with what was seen, for the Log. A second finger has a
 * key of its own (300 left, 309 right). Swipes are Supernote's. A tap waits for a second one only if a double
 * tap does something. All of it but reading the log is on the main thread.
 */
final class SideBarWatcher {
    private static final String TAG = "FloatingToolbar";
    private static final Pattern KEY = Pattern.compile("interceptKeyTq keycode=(\\d+) down=(true|false)");
    private static final Pattern FINGER = Pattern.compile("(?:onPressed|onSlide) type: ([12])\\s+action:(\\d) ev\\w*key(\\d+) position(\\d+)");
    private static final int SWIPE = 25; // the shortest swipe, of the bar's 237 or so
    private static final long TAP_MS = 600;    // a still touch longer than this is no tap (recorded ones: up to 530)
    private static final long DOUBLE_MS = 400; // from a tap's lift to the next touch

    interface Listener {
        void onGesture(String gesture, String words);
    }

    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile boolean running;
    private Process process;
    volatile Set<String> enabled = new java.util.HashSet<>();
    String status = "off";

    // The touch in progress.
    private char side = 0; // 'L' or 'R' (0: none)
    private double downAt;
    private int first, last; // the finger's position (-1: not told)
    private boolean two; // a second finger was on the bar too
    private int seconds; // how many times it touched
    private boolean firstDown, secondDown; // the touch ends when both are up

    /** Taps on one bar, waiting for a possible second one. */
    private final class Taps {
        final char side;
        boolean waiting; // for the second tap
        boolean two;     // the first one was with two fingers
        String raw;
        final Runnable done = this::flush;

        Taps(char side) { this.side = side; }

        void tap(boolean withTwo, String r) {
            main.removeCallbacks(done);
            if (waiting) {
                waiting = false;
                if (two != withTwo) send("sbUnknown", name(side) + ": one tap with one finger, one with two (" + r + ")");
                else if (two) send("sb" + side + "Two", name(side) + " two-finger double tap");
                else send("sb" + side + "Double", name(side) + " double tap");
                return;
            }
            waiting = true;
            two = withTwo;
            raw = r;
            if (two || enabled.contains("sb" + side + "Double")) main.postDelayed(done, DOUBLE_MS);
            else flush();
        }

        /** The bar is touched again: what that is decides. */
        void wait2() {
            main.removeCallbacks(done);
        }

        void flush() {
            main.removeCallbacks(done);
            if (!waiting) return;
            waiting = false;
            if (two) send("sbUnknown", name(side) + ": one two-finger tap (" + raw + ")");
            else send("sb" + side + "Tap", name(side) + " tap (" + raw + ")");
        }
    }

    private final Taps leftTaps = new Taps('L'), rightTaps = new Taps('R');

    SideBarWatcher(Listener listener) {
        this.listener = listener;
    }

    void start() {
        if (running) return;
        running = true;
        Thread t = new Thread(this::run, "capture-sidebar");
        t.setDaemon(true);
        t.start();
    }

    void stop() {
        running = false;
        main.removeCallbacksAndMessages(null);
        if (process != null) process.destroy();
        status = "off";
    }

    private void run() {
        String[][] commands = {
                {"logcat", "-b", "main", "-b", "system", "-T", "1", "-v", "epoch", "-s", "WindowManager:D", "GestureService:D"},
                {"logcat", "-T", "1", "-v", "epoch", "-s", "WindowManager:D", "GestureService:D"},
        };
        int set = 0, again = 0;
        while (running && set < commands.length) {
            String[] cmd = commands[set];
            long started = System.currentTimeMillis();
            try {
                process = new ProcessBuilder(cmd).redirectErrorStream(true).start();
                status = "reading the system log" + (again > 0 ? " (started again " + again + "x)" : "");
                try (BufferedReader r = new BufferedReader(new InputStreamReader(process.getInputStream()))) {
                    String line;
                    while (running && (line = r.readLine()) != null) {
                        if (!line.contains(" type: ") && !line.contains("interceptKeyTq")) continue;
                        final String l = line;
                        main.post(() -> {
                            if (running) handle(l);
                        });
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "side bar log: " + e);
                status = "could not read the system log (" + e.getMessage() + ")";
            } finally {
                if (process != null) process.destroy();
            }
            if (!running) return;
            // A logcat that quit at once didn't like its options: try the next set. One that ran a while was
            // cut off (the system does that to a slow reader): start it again.
            if (System.currentTimeMillis() - started > 3000) again++;
            else set++;
            try {
                Thread.sleep(500);
            } catch (InterruptedException e) {
                return;
            }
        }
        if (running) status = "stopped";
    }

    private static double timeOf(String line) {
        try {
            String s = line.trim();
            return Double.parseDouble(s.substring(0, s.indexOf(' ')));
        } catch (Exception e) {
            return System.currentTimeMillis() / 1000.0;
        }
    }

    private void handle(String line) {
        Matcher m = FINGER.matcher(line);
        if (m.find()) {
            char at = "1".equals(m.group(1)) ? 'L' : 'R';
            if (!"0".equals(m.group(2))) { // lifted (its key usually told that already)
                if (side == at) lifted(false, line);
                return;
            }
            int pos = Integer.parseInt(m.group(4));
            if (side != at) {
                if (side != 0 || endedSide == at && timeOf(line) - endedAt < 0.3) return; // late, from the touch before
                began(at, line);
                firstDown = true;
            }
            if (first < 0) first = pos;
            last = pos;
            return;
        }
        m = KEY.matcher(line);
        if (!m.find()) return;
        int code = Integer.parseInt(m.group(1));
        boolean down = "true".equals(m.group(2));
        if (code == 301 || code == 310) {
            char at = code == 301 ? 'L' : 'R';
            if (down) {
                if (side != at || timeOf(line) - downAt > 0.3) began(at, line); // else begun by a line just before
                firstDown = true;
            } else if (side == at) lifted(false, line);
        } else if (code == 300 || code == 309) {
            char at = code == 300 ? 'L' : 'R';
            if (down) {
                if (side != at) began(at, line);
                two = secondDown = true;
                seconds++;
            } else if (side == at) lifted(true, line);
        }
    }

    private char endedSide = 0;
    private double endedAt;

    private void began(char at, String line) {
        side = at;
        downAt = timeOf(line);
        first = last = -1;
        seconds = 0;
        two = secondDown = firstDown = false;
        taps(at).wait2();
    }

    private void lifted(boolean second, String line) {
        if (second) secondDown = false;
        else firstDown = false;
        if (!firstDown && !secondDown) ended(line);
    }

    private Taps taps(char at) {
        return at == 'L' ? leftTaps : rightTaps;
    }

    private String where() {
        return first < 0 ? "not told" : first + " to " + last;
    }

    private static String name(char side) {
        return side == 'L' ? "Left side bar" : "Right side bar";
    }

    /** Name the touch that just ended, from how far the finger went and how long it stayed. */
    private void ended(String line) {
        final char at = side;
        side = 0;
        endedSide = at;
        endedAt = timeOf(line);
        double dur = endedAt - downAt;
        String raw = String.format(Locale.US, "%.2f s, position %s", dur, where());
        if (two) raw += ", second finger " + seconds + "x";
        String fingers = two ? "two fingers, " : "";
        if (Math.abs(first - last) >= SWIPE) other(at, fingers + "swipe " + (first > last ? "up" : "down") + ", left to Supernote", raw);
        else if (dur * 1000 >= TAP_MS) other(at, fingers + "too long for a tap", raw);
        else taps(at).tap(two, raw);
    }

    /** Not a tap: only for the Log. One before it on that bar was a single tap. */
    private void other(char at, String what, String raw) {
        taps(at).flush();
        send("sbUnknown", name(at) + ": " + what + " (" + raw + ")");
    }

    private void send(String g, String words) {
        if (TestRecorder.isActive()) TestRecorder.add("CAPTURE", g + " (" + words + ")");
        listener.onGesture(g, words);
    }
}
