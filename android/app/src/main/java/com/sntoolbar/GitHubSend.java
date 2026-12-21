package com.sntoolbar;

import android.util.Base64;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Test menu > Send to Claude: uploads a report (the plugin's diagnostics, written by JS, plus the
 * recent system log) and, if asked, the last test recording to a private GitHub repository, with the
 * user's own token. Testing only; removed in the 1.0.0 clean-up.
 */
final class GitHubSend {
    static final String REPO = "rdeangelisiii/supernote-test-logs";
    private static final int LOG_LINES = 6000;

    private GitHubSend() {}

    /** Runs on a background thread. Returns a summary of what was uploaded, or throws. */
    static String send(String token, String report, String recordingPath) throws Exception {
        String stamp = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date());
        StringBuilder sb = new StringBuilder(report);
        sb.append("\n\n===== System log (last ").append(LOG_LINES).append(" lines) =====\n");
        sb.append(recentLog());
        String base = "logs/" + stamp;
        put(token, base + "-report.txt", sb.toString().getBytes(StandardCharsets.UTF_8), "Report " + stamp);
        String out = "Sent the report (" + base + "-report.txt)";
        if (recordingPath != null && !recordingPath.isEmpty()) {
            File f = new File(recordingPath);
            if (f.isFile()) {
                put(token, base + "-" + f.getName(), readAll(f), "Recording " + stamp);
                out += " and the recording " + f.getName();
            } else {
                out += "; the recording " + recordingPath + " wasn't found";
            }
        }
        return out + ".";
    }

    private static String recentLog() {
        StringBuilder sb = new StringBuilder();
        Process p = null;
        try {
            p = new ProcessBuilder("logcat", "-d", "-v", "time", "-t", String.valueOf(LOG_LINES)).redirectErrorStream(true).start();
            try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream()))) {
                String line;
                while ((line = r.readLine()) != null) sb.append(line).append('\n');
            }
        } catch (Exception e) {
            sb.append("could not read the system log: ").append(e);
        } finally {
            if (p != null) p.destroy();
        }
        return sb.toString();
    }

    private static byte[] readAll(File f) throws Exception {
        try (InputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            return bo.toByteArray();
        }
    }

    /** Create a file in the repository (the GitHub contents API). */
    private static void put(String token, String path, byte[] data, String message) throws Exception {
        URL url = new URL("https://api.github.com/repos/" + REPO + "/contents/" + path);
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        try {
            c.setRequestMethod("PUT");
            c.setConnectTimeout(20000);
            c.setReadTimeout(60000);
            c.setDoOutput(true);
            c.setRequestProperty("Authorization", "Bearer " + token.trim());
            c.setRequestProperty("Accept", "application/vnd.github+json");
            c.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
            c.setRequestProperty("User-Agent", "FloatingToolbar-test");
            c.setRequestProperty("Content-Type", "application/json");
            String body = "{\"message\":" + quote(message) + ",\"content\":\""
                    + Base64.encodeToString(data, Base64.NO_WRAP) + "\"}";
            byte[] b = body.getBytes(StandardCharsets.UTF_8);
            c.setFixedLengthStreamingMode(b.length);
            try (OutputStream os = c.getOutputStream()) {
                os.write(b);
            }
            int code = c.getResponseCode();
            if (code / 100 != 2) {
                String msg = "";
                try (InputStream es = c.getErrorStream()) {
                    if (es != null) {
                        byte[] eb = new byte[600];
                        int n = es.read(eb);
                        if (n > 0) msg = new String(eb, 0, n, StandardCharsets.UTF_8);
                    }
                } catch (Exception ignored) {
                }
                String why = code == 401 ? "the token was refused" : code == 403 || code == 404 ? "the token can't write to " + REPO : "GitHub said " + code;
                throw new Exception(why + (msg.isEmpty() ? "" : " (" + msg.replace('\n', ' ') + ")"));
            }
        } finally {
            c.disconnect();
        }
    }

    private static String quote(String s) {
        return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
    }
}
