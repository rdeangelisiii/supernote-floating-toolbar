package com.sntoolbar;

import android.util.Log;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Follows NOTE's tool changes by reading the system log, where NOTE's handwriting client logs every
 * tool it sends: "sendPenInfo type T width W color C", "sendEraserInfo N", "sendRegionInfo".
 * Line formats come from community research (Notipal); like the pen service they are unofficial and
 * a firmware update may change them. PluginHost runs as a system app, so it may read the log.
 */
final class HostLog {
    private static final String TAG = "FloatingToolbar";

    interface Listener {
        /** kind: "pen" (type, size, color set), "eraser" (type set) or "lasso". */
        void onTool(String kind, Integer type, Integer size, Integer color, String line);
    }

    private static final Pattern PEN = Pattern.compile("sendPenInfo:?\\s+type\\s+(-?\\d+)\\s+width\\s+(-?\\d+)\\s+color\\s+(-?\\d+)");
    private static final Pattern ERASER = Pattern.compile("sendEraserInfo\\s+(-?\\d+)");
    private static final Pattern RECOG_ERASER = Pattern.compile("sendRecognitionEraserInfo:\\s*(-?\\d+)");
    private static final Pattern LASSO = Pattern.compile("\\bsendRegionInfo\\b");
    /** NOTE's two-finger hold (its temporary eraser) starting (true) and ending (false). */
    private static final Pattern GESTURE = Pattern.compile("eventCallBack\\s+(true|false)");

    private static final String[] FOLLOW = {"logcat", "-T", "1", "-v", "brief", "-s", "HandWriteClient:D"};
    private static final String[] RECENT = {"logcat", "-d", "-t", "400", "-v", "brief", "-s", "HandWriteClient:D"};

    private final Listener listener;
    private volatile boolean running;
    private Thread thread;
    private Process process;

    HostLog(Listener listener) {
        this.listener = listener;
    }

    /** Parse one log line; true if it was a tool line. */
    private boolean handle(String line) {
        if (line == null || !line.contains("HandWriteClient") || line.contains("DigestHandWriteClient") || line.contains("reply")) {
            return false;
        }
        Matcher m = PEN.matcher(line);
        if (m.find()) {
            listener.onTool("pen", toInt(m.group(1)), toInt(m.group(2)), toInt(m.group(3)), line);
            return true;
        }
        m = ERASER.matcher(line);
        if (m.find()) {
            listener.onTool("eraser", toInt(m.group(1)), null, null, line);
            return true;
        }
        m = RECOG_ERASER.matcher(line);
        if (m.find()) {
            listener.onTool("eraser", null, null, null, line);
            return true;
        }
        m = GESTURE.matcher(line);
        if (m.find()) {
            listener.onTool("gesture", "true".equals(m.group(1)) ? 1 : 0, null, null, line);
            return true;
        }
        if (LASSO.matcher(line).find()) {
            listener.onTool("lasso", null, null, null, line);
            return true;
        }
        return false;
    }

    private static Integer toInt(String s) {
        try {
            return Integer.parseInt(s);
        } catch (Exception e) {
            return null;
        }
    }

    void start() {
        if (running) return;
        running = true;
        thread = new Thread(this::run, "toolbar-hostlog");
        thread.setDaemon(true);
        thread.start();
    }

    void stop() {
        running = false;
        Process p = process;
        if (p != null) p.destroy();
    }

    private void run() {
        // The most recent tool line already in the log tells the tool in use right now.
        replayLatest();
        int failures = 0;
        while (running && failures < 5) {
            try {
                process = new ProcessBuilder(FOLLOW).redirectErrorStream(true).start();
                try (BufferedReader r = new BufferedReader(new InputStreamReader(process.getInputStream()))) {
                    String line;
                    while (running && (line = r.readLine()) != null) handle(line);
                }
            } catch (Exception e) {
                Log.w(TAG, "log reader: " + e);
            } finally {
                if (process != null) process.destroy();
                process = null;
            }
            if (!running) return;
            failures++;
            try {
                Thread.sleep(1000L * failures);
            } catch (InterruptedException e) {
                return;
            }
        }
        Log.w(TAG, "log reader stopped");
    }

    private void replayLatest() {
        Process p = null;
        String last = null;
        try {
            p = new ProcessBuilder(RECENT).redirectErrorStream(true).start();
            try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream()))) {
                String line;
                while ((line = r.readLine()) != null) {
                    if (line.contains("sendPenInfo") || line.contains("sendEraserInfo")
                            || line.contains("sendRecognitionEraserInfo") || line.contains("sendRegionInfo")) {
                        last = line;
                    }
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "log replay: " + e);
        } finally {
            if (p != null) p.destroy();
        }
        if (last != null) handle(last);
    }
}
