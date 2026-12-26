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
        /**
         * kind: "pen" (type, size, color set), "eraser" (type set) or "lasso"; "penEnd" (what the pen's eraser
         * end is; type: 0 spot, 1 stroke); "penEraser" (type: the pen service's; size 1: made with the
         * pen's eraser end, 2: with its button held).
         */
        void onTool(String kind, Integer type, Integer size, Integer color, String line);
    }

    private static final Pattern PEN = Pattern.compile("sendPenInfo:?\\s+type\\s+(-?\\d+)\\s+width\\s+(-?\\d+)\\s+color\\s+(-?\\d+)");
    private static final Pattern ERASER = Pattern.compile("sendEraserInfo\\s+(-?\\d+)");
    private static final Pattern RECOG_ERASER = Pattern.compile("sendRecognitionEraserInfo:\\s*(-?\\d+)");
    private static final Pattern LASSO = Pattern.compile("\\bsendRegionInfo\\b");
    /** NOTE's two-finger hold (its temporary eraser) starting (true) and ending (false). */
    private static final Pattern GESTURE = Pattern.compile("eventCallBack\\s+(true|false)");

    /** A finished pen stroke, with the tool it was made with (3, 9 and 16: Region, Stroke and Spot Eraser). */
    private static final Pattern TRAIL = Pattern.compile("push trail num.*penType is (\\d+)(?:, penWidth is (\\d+))?");
    /** What the pen's eraser end is (0 spot, 1 stroke): NOTE sends it when a note opens. Not tied to its toolbar's eraser. */
    private static final Pattern PEN_END = Pattern.compile("sendElectronicEraserInfo\\s+([01])\\b");
    private static final Pattern BUTTON = Pattern.compile("isLamyButtonDoubleClick (true|false)");
    /** The stylus button's last press was a double one (NOTE's lasso). */
    static volatile boolean buttonDouble = false;

    private static final String[] FOLLOW = {"logcat", "-T", "1", "-v", "brief", "-s", "HandWriteClient:D", "drawAPP:I", "NotePresenter:I"};
    private static final String[] RECENT = {"logcat", "-d", "-t", "400", "-v", "brief", "-s", "HandWriteClient:D"};

    /** Told of every stroke NOTE records on the page: its pen type (3 region, 9 stroke eraser, 4 lasso, others pens). */
    interface Trails {
        /** The Spot Eraser: the log gives it the Ink pen's type, but a width Ink doesn't have. */
        int SPOT = 116;
        void onTrail(int type);
    }
    static volatile Trails trails;
    /** The same, for CaptureMonitor (a shortcut's Quick use). */
    static volatile Trails trailsToo;
    /** NOTE's log has told of a stroke, so it tells of every one. */
    static volatile boolean trailsSeen = false;

    /** How many pen strokes (ink, not erasers or the lasso) it has told of. Only the log reader's thread counts. */
    static volatile int inks = 0;

    private final Listener listener;
    private volatile boolean running;
    private Thread thread;
    private Process process;

    HostLog(Listener listener) {
        this.listener = listener;
    }

    /** Parse one log line; true if it was a tool line. */
    private boolean handle(String line) {
        if (line != null && !line.contains("HandWriteClient")) {
            erasers(line);
            return false;
        }
        if (line == null || !line.contains("HandWriteClient") || line.contains("DigestHandWriteClient") || line.contains("reply")) {
            return false;
        }
        Matcher m = PEN_END.matcher(line);
        if (m.find()) {
            listener.onTool("penEnd", toInt(m.group(1)), null, null, line);
            return false;
        }
        m = PEN.matcher(line);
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

    private void erasers(String line) {
        Matcher m;
        if (line.contains("isLamyButtonDoubleClick")) {
            m = BUTTON.matcher(line);
            if (m.find()) buttonDouble = "true".equals(m.group(1));
        } else if (line.contains("push trail num")) {
            m = TRAIL.matcher(line);
            int with = CaptureMonitor.strokeWith;
            Integer type = m.find() ? toInt(m.group(1)) : null;
            if (type == null) return;
            if (with != 0) listener.onTool("penEraser", type, with, null, line);
            trailsSeen = true;
            Trails too = trailsToo;
            if (too != null) too.onTrail(type);
            Trails t = trails;
            Integer width = toInt(m.group(2));
            boolean spot = type == 16 && width != null && (width == 1900 || width == 2500);
            if (!spot && (type == 10 || type == 11 || type == 15 || type == 16)) inks++;
            if (t != null) t.onTrail(spot ? Trails.SPOT : type);
        }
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
        String last = null, end = null;
        try {
            p = new ProcessBuilder(RECENT).redirectErrorStream(true).start();
            try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream()))) {
                String line;
                while ((line = r.readLine()) != null) {
                    if (PEN_END.matcher(line).find()) end = line;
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
        if (end != null) handle(end);
        if (last != null) handle(last);
    }
}
