package com.sntoolbar;

import android.os.Environment;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileWriter;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.List;

/**
 * Temporary research tool: records the system log between Start and Stop, to see how the side
 * bar's undo and redo swipes reach NOTE. Read-only: it sends nothing to NOTE or the pen service.
 */
final class Capture {
    private static final int MAX_LOG_LINES = 8000;

    private static volatile boolean active = false;
    private static long startedAt = 0;

    private Capture() {}

    static boolean isActive() {
        return active;
    }

    static synchronized void start() {
        startedAt = System.currentTimeMillis();
        active = true;
    }

    /** Stop and return the system log lines written since Start, oldest first. */
    static List<String> stop() {
        long from;
        synchronized (Capture.class) {
            active = false;
            from = startedAt;
        }
        List<String> out = new ArrayList<>();
        Process p = null;
        try {
            // -v epoch: each line starts with seconds since 1970, so lines before Start can be dropped.
            p = new ProcessBuilder("logcat", "-d", "-v", "epoch", "-t", "30000").redirectErrorStream(true).start();
            try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream()))) {
                String line;
                while ((line = r.readLine()) != null) {
                    double t = epochOf(line);
                    if (t > 0 && t * 1000 < from) continue;
                    if (line.contains("FloatingToolbar") || line.contains("ReactNativeJS")) continue;
                    out.add(line.trim());
                    if (out.size() > MAX_LOG_LINES) out.remove(0);
                }
            }
        } catch (Exception e) {
            out.add("could not read the system log: " + e);
        } finally {
            if (p != null) p.destroy();
        }
        return out;
    }

    static double epochOf(String line) {
        try {
            String s = line.trim();
            int sp = s.indexOf(' ');
            return Double.parseDouble(sp > 0 ? s.substring(0, sp) : s);
        } catch (Exception e) {
            return 0;
        }
    }

    /** Save the capture as a text file NOTE's file manager can see. Returns the path or an error. */
    static String save(List<String> lines) {
        String[] dirs = {"Document", "EXPORT", ""};
        Exception last = null;
        for (String d : dirs) {
            try {
                File dir = d.isEmpty() ? Environment.getExternalStorageDirectory()
                        : new File(Environment.getExternalStorageDirectory(), d);
                File f = new File(dir, "FloatingToolbar-undo-capture.txt");
                try (FileWriter w = new FileWriter(f, false)) {
                    for (String l : lines) w.write(l + "\n");
                }
                return f.getAbsolutePath();
            } catch (Exception e) {
                last = e;
            }
        }
        return "not saved (" + last + ")";
    }
}
