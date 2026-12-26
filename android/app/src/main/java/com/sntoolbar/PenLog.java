package com.sntoolbar;

import android.util.Log;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Capture: the stylus button, and either end of the pen coming near the screen or leaving it. Android
 * tells the plugin of the pen only while it touches the screen, so a button pressed while hovering never
 * reaches CaptureMonitor as an event. The system's own pen reader logs it:
 *   1798234333.598  1289  1646 I dev/input/pen event: EV_KEY   BTN_STYLUS             DOWN
 * BTN_DIGI is the tip near the screen, BTN_TOOL_RUBBER the eraser end. NOTE logs the same lines while it
 * is open; the system's reader started first, so the lowest process number is the one listened to.
 */
final class PenLog {
    private static final String TAG = "FloatingToolbar";
    private static final Pattern LINE =
            Pattern.compile("^\\s*(\\d+)\\.(\\d{3})\\s+(\\d+)\\s+\\d+\\s+\\w\\s+dev/input/pen event\\s*:.*\\b(BTN_STYLUS|BTN_DIGI|BTN_TOOL_RUBBER)\\s+(DOWN|UP)");

    interface Listener {
        /** key: BTN_STYLUS, BTN_DIGI or BTN_TOOL_RUBBER. at: when (as System.currentTimeMillis). */
        void onPenKey(String key, boolean down, long at);
    }

    private final Listener listener;
    private volatile boolean running;
    private Process process;
    private int reader = Integer.MAX_VALUE;
    private int presses = 0;
    private String status = "off";

    PenLog(Listener listener) {
        this.listener = listener;
    }

    void start() {
        if (running) return;
        running = true;
        Thread t = new Thread(this::run, "capture-penlog");
        t.setDaemon(true);
        t.start();
    }

    void stop() {
        running = false;
        if (process != null) process.destroy();
        status = "off";
    }

    /** For the report. */
    String status() {
        return status + ", " + presses + " presses seen";
    }

    private void run() {
        // The tag has spaces, which logcat's own filters can't take: it looks for the words instead.
        String[][] commands = {
                {"logcat", "-T", "1", "-v", "epoch", "-e", "BTN_(STYLUS|DIGI|TOOL_RUBBER)", "*:I"},
                {"logcat", "-T", "1", "-v", "epoch", "*:I"},
        };
        for (String[] cmd : commands) {
            long started = System.currentTimeMillis();
            try {
                process = new ProcessBuilder(cmd).redirectErrorStream(true).start();
                status = "reading the system log";
                try (BufferedReader r = new BufferedReader(new InputStreamReader(process.getInputStream()))) {
                    String line;
                    while (running && (line = r.readLine()) != null) handle(line);
                }
            } catch (Exception e) {
                Log.w(TAG, "pen log: " + e);
                status = "could not read the system log (" + e.getMessage() + ")";
            } finally {
                if (process != null) process.destroy();
            }
            if (!running) return;
            // A logcat that quit at once didn't like its options: try the next set.
            if (System.currentTimeMillis() - started > 3000) break;
        }
        status = "stopped";
    }

    void handle(String line) {
        if (!line.contains("BTN_")) return;
        Matcher m = LINE.matcher(line);
        if (!m.find()) return;
        int pid = Integer.parseInt(m.group(3));
        if (pid > reader) return; // NOTE telling the same
        reader = pid;
        boolean down = "DOWN".equals(m.group(5));
        if (down && "BTN_STYLUS".equals(m.group(4))) presses++;
        listener.onPenKey(m.group(4), down, Long.parseLong(m.group(1)) * 1000 + Long.parseLong(m.group(2)));
    }
}
