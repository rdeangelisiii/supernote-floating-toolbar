package com.sntoolbar;

import android.os.Environment;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileWriter;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Test menu: Record / Stop. While recording it keeps the raw events of the test pad and of the
 * screen-wide plugin listener; Stop adds the system log written since Record and saves it all,
 * oldest first, as a text file in EXPORT (or Document). Read-only: it sends nothing to NOTE or the
 * pen service.
 */
final class TestRecorder {
    private static final int MAX_LINES = 60000;
    private static final int MAX_LOG_LINES = 20000;

    private static volatile boolean active = false;
    private static long startedAt = 0;
    private static final List<String> lines = new ArrayList<>();

    private TestRecorder() {}

    static boolean isActive() {
        return active;
    }

    /** When recording started (ms), or 0 when not recording. */
    static long startedAt() {
        return active ? startedAt : 0;
    }

    static synchronized void start() {
        lines.clear();
        startedAt = System.currentTimeMillis();
        active = true;
    }

    /** One raw event line; source is PAD or SCREEN. */
    static synchronized void add(String source, String text) {
        if (!active || lines.size() >= MAX_LINES) return;
        lines.add(String.format(Locale.US, "%.3f %s %s", System.currentTimeMillis() / 1000.0, source, text));
    }

    /** Stop, add the system log since start, and save. Returns the file path or an error. */
    static String stopAndSave() {
        long from;
        List<String> mine;
        synchronized (TestRecorder.class) {
            active = false;
            from = startedAt;
            mine = new ArrayList<>(lines);
        }
        List<String> out = new ArrayList<>();
        Process p = null;
        try {
            p = new ProcessBuilder("logcat", "-d", "-v", "epoch", "-t", "40000").redirectErrorStream(true).start();
            try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream()))) {
                String line;
                while ((line = r.readLine()) != null) {
                    double t = epochOf(line);
                    if (t > 0 && t * 1000 < from) continue;
                    if (line.contains("ReactNativeJS")) continue;
                    out.add(line.trim());
                    if (out.size() > MAX_LOG_LINES) out.remove(0);
                }
            }
        } catch (Exception e) {
            out.add("could not read the system log: " + e);
        } finally {
            if (p != null) p.destroy();
        }
        out.addAll(mine);
        out.sort((a, b) -> Double.compare(epochOf(a), epochOf(b)));
        String name = "FloatingToolbar-test-"
                + new java.text.SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new java.util.Date(from)) + ".txt";
        return save(name, out);
    }

    private static double epochOf(String line) {
        try {
            String s = line.trim();
            int sp = s.indexOf(' ');
            return Double.parseDouble(sp > 0 ? s.substring(0, sp) : s);
        } catch (Exception e) {
            return 0;
        }
    }

    private static String save(String name, List<String> out) {
        String[] dirs = {"EXPORT", "Document"};
        Exception last = null;
        for (String d : dirs) {
            try {
                File f = new File(new File(Environment.getExternalStorageDirectory(), d), name);
                try (FileWriter w = new FileWriter(f, false)) {
                    w.write("Floating Toolbar test recording: " + out.size() + " lines\n");
                    for (String l : out) w.write(l + "\n");
                }
                return f.getAbsolutePath();
            } catch (Exception e) {
                last = e;
            }
        }
        return "not saved (" + last + ")";
    }
}
