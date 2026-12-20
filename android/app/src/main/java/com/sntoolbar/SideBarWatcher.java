package com.sntoolbar;

import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Capture: the side bar. Its touches never reach the plugin as events; they show in the system
 * log as keys (310 while a finger is on it, 300/301 for Supernote's own swipe actions) and slide
 * codes (193/194, 196/197). This reads the log and names each touch: sbTap, sbDouble, sbHold,
 * sbUp, sbDown, or sbUnknown with its codes. The naming is a first guess from one recording;
 * every touch is logged with its raw pattern so it can be corrected.
 */
final class SideBarWatcher {
    private static final String TAG = "FloatingToolbar";
    private static final Pattern KEY = Pattern.compile("interceptKeyTq keycode=(\\d+) down=(true|false)");
    private static final Pattern SLIDE = Pattern.compile("ratta_report_slide_updown: keycode=(\\d+)");
    private static final long DOUBLE_MS = 700; // side-bar touches are slower to report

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
    private double downAt = -1;
    private final List<Integer> codes = new ArrayList<>();
    private boolean swiped;
    // Taps waiting for a possible second one.
    private int taps;
    private String firstTapWords;
    private final Runnable tapDone = this::flushTaps;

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
        if (process != null) process.destroy();
        status = "off";
    }

    private void run() {
        String[][] commands = {
                {"logcat", "-b", "main", "-b", "system", "-b", "kernel", "-T", "1", "-v", "epoch",
                        "-s", "WindowManager:D", "ratta_report_slide_updown:*"},
                {"logcat", "-b", "main", "-b", "system", "-T", "1", "-v", "epoch", "-s", "WindowManager:D"},
        };
        for (String[] cmd : commands) {
            long started = System.currentTimeMillis();
            try {
                process = new ProcessBuilder(cmd).redirectErrorStream(true).start();
                status = cmd.length > 12 ? "reading the system log" : "reading the system log (no slide codes)";
                try (BufferedReader r = new BufferedReader(new InputStreamReader(process.getInputStream()))) {
                    String line;
                    while (running && (line = r.readLine()) != null) handle(line);
                }
            } catch (Exception e) {
                Log.w(TAG, "side bar log: " + e);
                status = "could not read the system log (" + e.getMessage() + ")";
            } finally {
                if (process != null) process.destroy();
            }
            if (!running) return;
            // A logcat that quit at once didn't like its options: try the next set.
            if (System.currentTimeMillis() - started > 3000) return;
        }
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
        Matcher k = KEY.matcher(line);
        if (k.find()) {
            int code = Integer.parseInt(k.group(1));
            boolean down = "true".equals(k.group(2));
            if (code == 310) {
                if (down && downAt < 0) {
                    downAt = timeOf(line);
                    codes.clear();
                    swiped = false;
                } else if (!down && downAt >= 0) {
                    double dur = timeOf(line) - downAt;
                    downAt = -1;
                    if (!swiped) touchEnded(dur);
                }
            } else if ((code == 300 || code == 301) && down) {
                // Supernote's own side-bar swipe keys (which way is which: a first guess).
                swiped = true;
                post(code == 300 ? "sbUp" : "sbDown", "Side bar swipe " + (code == 300 ? "up" : "down") + " (key " + code + ")");
            }
            return;
        }
        Matcher s = SLIDE.matcher(line);
        if (s.find() && downAt >= 0) codes.add(Integer.parseInt(s.group(1)));
    }

    /** Name the touch that just ended, from its length and slide codes. */
    private void touchEnded(double dur) {
        String raw = String.format(Locale.US, "%.2f s, codes %s", dur, codes.isEmpty() ? "none" : codes.toString());
        // A run of codes in one direction is a swipe; a short touch with few codes is a tap; a
        // long one is a hold.
        int ups = 0, downs = 0;
        for (int c : codes) {
            if (c == 193 || c == 196) ups++;
            else if (c == 194 || c == 197) downs++;
        }
        if (codes.size() >= 4 && Math.abs(ups - downs) >= 2) {
            post(ups > downs ? "sbUp" : "sbDown", "Side bar swipe " + (ups > downs ? "up" : "down") + " (" + raw + ")");
        } else if (dur < 0.6) {
            tap("Side bar tap (" + raw + ")");
        } else if (dur >= 0.8) {
            post("sbHold", "Side bar press and hold (" + raw + ")");
        } else {
            post("sbUnknown", "Side bar: unknown pattern (" + raw + ")");
        }
    }

    private void tap(String words) {
        main.post(() -> {
            main.removeCallbacks(tapDone);
            taps++;
            if (taps == 1) firstTapWords = words;
            if (taps >= 2) {
                taps = 0;
                send("sbDouble", "Side bar double tap");
            } else if (enabled.contains("sbDouble")) {
                main.postDelayed(tapDone, DOUBLE_MS);
            } else {
                flushTaps();
            }
        });
    }

    private void flushTaps() {
        if (taps == 0) return;
        taps = 0;
        send("sbTap", firstTapWords);
    }

    private void post(String g, String words) {
        main.post(() -> send(g, words));
    }

    private void send(String g, String words) {
        if (TestRecorder.isActive()) TestRecorder.add("CAPTURE", g + " (" + words + ")");
        listener.onGesture(g, words);
    }
}
