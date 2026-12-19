package com.sntoolbar;

import android.app.ActivityManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;

import androidx.annotation.NonNull;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * JS bridge for the floating toolbar ("FloatingToolbar" in NativeModules).
 *
 * The toolbar is a system overlay window (PluginHost may draw over other apps). It is shown only
 * while NOTE is the app in front, and only when JS has enabled it.
 *
 * Events to JS: ftTap {button}, ftMoved {x, y}, ftOption {id}, ftMenuClosed, ftVisible {visible, pkg, activity}.
 */
public class ToolbarModule extends ReactContextBaseJavaModule {
    private static final String TAG = "FloatingToolbar";
    private static final String NOTE_PKG = "com.ratta.supernote.note";
    private static final String PREFS = "floating_toolbar";
    private static final long WATCH_MS = 700;
    private static final float[] SCALES = {0.8f, 1.0f, 1.25f};

    private final Handler main = new Handler(Looper.getMainLooper());
    /** One thread for all pen-service calls, so they reach the service in order. */
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    /** No-ink area updates get their own lane, so they never wait behind pen or tool requests. */
    private final ExecutorService areas = Executors.newSingleThreadExecutor();

    private ToolbarView toolbar;
    private boolean toolbarAttached;
    private WindowManager.LayoutParams toolbarParams;

    private OptionMenu menu;
    private WindowManager.LayoutParams menuParams;

    private boolean enabled;
    private boolean noteInFront;
    private int sizeLevel = 1;
    private boolean showSettings = true;
    private int moveMode = ToolbarView.MOVE_DRAG;
    private boolean holdSettings = true;
    /** Automatic shape changes near edges: 1 when released, 2 while dragging. */
    private int shapeMode = 1;
    /** A shape chosen in Settings (ToolbarView.shapeOf(family, turn)), or -1 for Automatic. */
    private int fixedShape = -1;
    /** Automatic uses the alternate shapes: wide diamond, Tetris and L/J instead of diamond, line and corner. */
    private boolean autoAlt = false;
    /** The custom buttons as JS describes them (JSON list, see ToolbarView.setCustoms). */
    private String customsJson = "[]";
    /** Magnet: a toolbar released near an edge or corner clicks against it. */
    private boolean magnet = false;
    /** The toolbar's current Automatic shape (ToolbarView.shapeOf), remembered with its position. */
    private int shape = ToolbarView.SHAPE_DIAMOND;
    /** Toolbar size when the drag started: the zones are judged by this box under the finger. */
    private int dragW, dragH;
    private boolean penOverToolbar = false;
    private boolean penOverMenu = false;
    private final Rect menuRect = new Rect();
    private String lastAreas = null; // what was last sent, to skip repeat binder calls
    private String penLabel = "";
    private int penType = ToolbarView.PEN_NEEDLE;
    private int penColor = 0;
    private String activeTool;
    private boolean eraserRegion = false;
    /** Saved window position; UNSET until the toolbar has been placed (then the default spot). */
    private static final int UNSET = Integer.MIN_VALUE;
    private int posX = UNSET, posY = UNSET;

    private Thread watcher;
    private volatile boolean watching;

    public ToolbarModule(ReactApplicationContext ctx) {
        super(ctx);
    }

    @NonNull
    @Override
    public String getName() {
        return "FloatingToolbar";
    }

    private Context ctx() {
        return getReactApplicationContext();
    }

    private WindowManager wm() {
        return (WindowManager) ctx().getSystemService(Context.WINDOW_SERVICE);
    }

    private void emit(String event, WritableMap data) {
        try {
            getReactApplicationContext()
                    .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                    .emit(event, data);
        } catch (Exception e) {
            Log.w(TAG, "emit " + event + " failed: " + e);
        }
    }

    private int[] screenSize() {
        DisplayMetrics m = new DisplayMetrics();
        wm().getDefaultDisplay().getRealMetrics(m);
        return new int[]{m.widthPixels, m.heightPixels};
    }

    // ------------------------------------------------------------------ JS API

    /** Required by NativeEventEmitter. */
    @ReactMethod
    public void addListener(String eventName) {}

    @ReactMethod
    public void removeListeners(double count) {}

    /** size: 0 small, 1 medium, 2 large. x/y: saved position or -1 for the default spot. */
    @ReactMethod
    public void configure(ReadableMap cfg) {
        sizeLevel = cfg.hasKey("size") ? cfg.getInt("size") : sizeLevel;
        showSettings = !cfg.hasKey("showSettings") || cfg.getBoolean("showSettings");
        if (cfg.hasKey("moveMode")) moveMode = cfg.getInt("moveMode");
        if (cfg.hasKey("holdSettings")) holdSettings = cfg.getBoolean("holdSettings");
        if (cfg.hasKey("shapeMode")) shapeMode = cfg.getInt("shapeMode");
        if (cfg.hasKey("fixedShape")) fixedShape = cfg.getInt("fixedShape");
        if (cfg.hasKey("autoAlt")) autoAlt = cfg.getBoolean("autoAlt");
        if (cfg.hasKey("customs")) customsJson = cfg.getString("customs");
        if (cfg.hasKey("magnet")) magnet = cfg.getBoolean("magnet");
        if (cfg.hasKey("shape")) shape = cfg.getInt("shape");
        penLabel = cfg.hasKey("penLabel") ? cfg.getString("penLabel") : penLabel;
        if (cfg.hasKey("penType")) penType = cfg.getInt("penType");
        if (cfg.hasKey("penColor")) penColor = cfg.getInt("penColor");
        if (cfg.hasKey("x")) posX = cfg.getInt("x");
        if (cfg.hasKey("y")) posY = cfg.getInt("y");
        // JS sends -1/-1 for "never moved". Any other value, negative ones too (a toolbar flush
        // with the left or top edge sits a few pixels past it), is a real position.
        if (posX == -1 && posY == -1) posX = posY = UNSET;
        main.post(this::applyConfig);
    }

    private HostLog hostLog;

        /** Resolves after ms milliseconds (JS timers don't run while the plugin is in the background). */
    @ReactMethod
    public void delay(double ms, Promise p) {
        main.postDelayed(() -> p.resolve(null), (long) ms);
    }

    /**
     * Start following NOTE's tool changes from the system log. Emits ftHostTool
     * {kind: "pen" | "eraser" | "lasso", type?, size?, color?, line}.
     */
    @ReactMethod
    public void watchHostTool() {
        if (hostLog != null) return;
        hostLog = new HostLog((kind, type, size, color, line) -> {
            WritableMap m = Arguments.createMap();
            m.putString("kind", kind);
            if (type != null) m.putInt("type", type);
            if (size != null) m.putInt("size", size);
            if (color != null) m.putInt("color", color);
            m.putString("line", line);
            emit("ftHostTool", m);
        });
        hostLog.start();
    }

    /** Which button gets the thick "in use" ring: "pen", "lasso", "eraser" or "" for none. */
    @ReactMethod
    public void setActiveTool(String tool) {
        activeTool = tool == null || tool.isEmpty() ? null : tool;
        main.post(() -> {
            if (toolbar != null) toolbar.setActiveTool(activeTool);
        });
    }

    /** Size label, pen type and pen color shown on the Pen button. */
    @ReactMethod
    public void setPenDisplay(String label, double type, double color) {
        penLabel = label == null ? "" : label;
        penType = (int) type;
        penColor = (int) color;
        main.post(() -> {
            if (toolbar != null) {
                toolbar.setPenType(penType);
                toolbar.setPenColor(penColor);
                toolbar.setHoldForSettings(holdSettings);
                toolbar.setCustoms(customsJson);
                toolbar.setShape(fixedShape >= 0 ? fixedShape : shape);
                toolbar.configure(sizeLevel, showSettings, moveMode, penLabel);
            }
        });
    }

    /** Eraser button icon: the Region Eraser's (true) or the regular eraser's. */
    @ReactMethod
    public void setEraserRegion(boolean region) {
        eraserRegion = region;
        main.post(() -> {
            if (toolbar != null) toolbar.setEraserRegion(region);
        });
    }

    /** Whether the toolbar should show while NOTE is in front. */
    @ReactMethod
    public void setEnabled(boolean on) {
        enabled = on;
        if (on) startWatching();
        main.post(this::syncVisibility);
    }

    /**
     * Open Supernote's own page for this plugin (Settings → Apps → Plugins → this plugin),
     * which has the Uninstall button. Unofficial: the Settings app's screen names are not
     * documented, so fall back to the Plugins list, then to Settings itself.
     * Resolves with which page was opened: "detail", "list", "settings" or "failed: …".
     */
    @ReactMethod
    public void openPluginPage(String pluginId, Promise p) {
        String[][] tries = {
                {"detail", "com.ratta.settings.application.PluginDetailFragment"},
                {"list", "com.ratta.settings.application.PluginManagerFragment"},
        };
        String error = "";
        for (String[] t : tries) {
            try {
                Intent i = new Intent(t[1]);
                i.setComponent(new ComponentName("com.ratta.settings", "com.ratta.settings.SettingsActivity"));
                i.putExtra("pluginId", pluginId);
                i.putExtra("fromAPP", pluginId);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                ctx().startActivity(i);
                p.resolve(t[0]);
                return;
            } catch (Exception e) {
                error = e.toString();
                Log.w(TAG, "openPluginPage " + t[0] + " failed: " + e);
            }
        }
        try {
            Intent i = new Intent(Settings.ACTION_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx().startActivity(i);
            p.resolve("settings");
        } catch (Exception e) {
            p.resolve("failed: " + error);
        }
    }

    @ReactMethod
    public void isEnabled(Promise p) {
        p.resolve(enabled);
    }

    @ReactMethod
    public void canDrawOverlays(Promise p) {
        p.resolve(Settings.canDrawOverlays(ctx()));
    }

    /** Switch NOTE's tool through the system pen service (unofficial). */
    @ReactMethod
    public void setPen(double type, double width, double color, Promise p) {
        io.execute(() -> p.resolve(HostPen.setPen((int) type, (int) width, (int) color)));
    }

    /** Options panel beside the toolbar. json: see OptionMenu. */
    @ReactMethod
    public void showMenu(String json) {
        main.post(() -> openMenu(json));
    }

    @ReactMethod
    public void hideMenu() {
        main.post(this::closeMenu);
    }

    @ReactMethod
    public void getPrefs(Promise p) {
        p.resolve(prefs().getString("json", null));
    }

    @ReactMethod
    public void setPrefs(String json) {
        prefs().edit().putString("json", json).apply();
    }

    // ------------------------------------------------------------------ undo/redo capture (temporary)

    @ReactMethod
    public void startCapture() {
        Capture.start();
    }

    @ReactMethod
    public void isCapturing(Promise p) {
        p.resolve(Capture.isActive());
    }

    /** Resolves {lines: number of log lines, saved: path or error, matches: lines about undo/redo}. */
    @ReactMethod
    public void stopCapture(Promise p) {
        new Thread(() -> {
            try {
                List<String> lines = Capture.stop();
                String saved = Capture.save(lines);
                com.facebook.react.bridge.WritableArray hits = Arguments.createArray();
                for (String l : lines) {
                    String low = l.toLowerCase(java.util.Locale.US);
                    if ((low.contains("undo") || low.contains("redo") || low.contains("revoke")
                            || low.contains("recover") || low.contains("gesture")) && hits.size() < 60) {
                        hits.pushString(l);
                    }
                }
                WritableMap m = Arguments.createMap();
                m.putInt("lines", lines.size());
                m.putString("saved", saved);
                m.putArray("matches", hits);
                p.resolve(m);
            } catch (Exception e) {
                p.reject("capture", e);
            }
        }, "toolbar-capture").start();
    }

    @ReactMethod
    public void hoverStats(Promise p) {
        main.post(() -> {
            WritableMap m = Arguments.createMap();
            m.putInt("events", toolbar != null ? toolbar.hoverEventCount() : 0);
            m.putBoolean("near", penOverToolbar);
            m.putString("fast", EinkFast.lastResult);
            p.resolve(m);
        });
    }

    @ReactMethod
    public void deviceInfo(Promise p) {
        WritableMap m = Arguments.createMap();
        m.putString("model", Build.MODEL);
        m.putString("board", Build.BOARD);
        m.putDouble("density", ctx().getResources().getDisplayMetrics().density);
        int[] s = screenSize();
        m.putInt("width", s[0]);
        m.putInt("height", s[1]);
        p.resolve(m);
    }

    private SharedPreferences prefs() {
        return ctx().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    // ------------------------------------------------------------------ foreground watch

    private void startWatching() {
        if (watching) return;
        watching = true;
        watcher = new Thread(() -> {
            String lastPkg = null, lastAct = null;
            while (watching) {
                String pkg = "", act = "";
                try {
                    ActivityManager am = (ActivityManager) ctx().getSystemService(Context.ACTIVITY_SERVICE);
                    @SuppressWarnings("deprecation")
                    List<ActivityManager.RunningTaskInfo> tasks = am.getRunningTasks(1);
                    if (!tasks.isEmpty() && tasks.get(0).topActivity != null) {
                        pkg = tasks.get(0).topActivity.getPackageName();
                        act = tasks.get(0).topActivity.getClassName();
                    }
                } catch (Exception e) {
                    Log.w(TAG, "getRunningTasks: " + e);
                }
                if (!pkg.equals(lastPkg) || !act.equals(lastAct)) {
                    lastPkg = pkg;
                    lastAct = act;
                    final boolean note = NOTE_PKG.equals(pkg);
                    final String fp = pkg, fa = act;
                    Log.i(TAG, "front: " + pkg + "/" + act);
                    main.post(() -> {
                        noteInFront = note;
                        frontPkg = fp;
                        frontActivity = fa;
                        syncVisibility();
                    });
                }
                try {
                    Thread.sleep(WATCH_MS);
                } catch (InterruptedException e) {
                    return;
                }
            }
        }, "toolbar-watch");
        watcher.setDaemon(true);
        watcher.start();
    }

    // ------------------------------------------------------------------ toolbar window (main thread)

    private String frontPkg = "", frontActivity = "";

    private void syncVisibility() {
        boolean want = enabled && noteInFront;
        if (want && !toolbarAttached) attachToolbar();
        else if (!want && toolbarAttached) detachToolbar();
        WritableMap m = Arguments.createMap();
        m.putBoolean("visible", toolbarAttached);
        m.putString("pkg", frontPkg);
        m.putString("activity", frontActivity);
        emit("ftVisible", m);
    }

    /** The shape settings last applied, to notice a turn or a switch of the Automatic rules. */
    private int appliedFixed = -2;
    private boolean appliedAlt = false;

    private void applyConfig() {
        if (toolbar == null) return;
        Rect before = toolbarAttached ? toolbarRect() : null;
        int oldShape = toolbar.shape();
        boolean shapeSettingsChanged = fixedShape != appliedFixed || autoAlt != appliedAlt;
        appliedFixed = fixedShape;
        appliedAlt = autoAlt;
        toolbar.setPenType(penType);
        toolbar.setPenColor(penColor);
        toolbar.setHoldForSettings(holdSettings);
        toolbar.setCustoms(customsJson);
        if (fixedShape >= 0) toolbar.setTailUp(false);
        toolbar.setShape(fixedShape >= 0 ? fixedShape : shape);
        toolbar.configure(sizeLevel, showSettings, moveMode, penLabel);
        if (!toolbarAttached) return;
        boolean resized = before.width() != toolbar.viewWidth() || before.height() != toolbar.viewHeight();
        if (posX != UNSET && (shapeSettingsChanged || resized || oldShape != toolbar.shape())) {
            // Turned, switched rules or changed size: choose the shape again for where it sits,
            // keeping the side against an edge (or its centre), and save the new spot.
            reshape(before, true);
            if (toolbarParams.x != posX || toolbarParams.y != posY || shape != oldShape) {
                posX = toolbarParams.x;
                posY = toolbarParams.y;
                WritableMap m = Arguments.createMap();
                m.putInt("x", posX);
                m.putInt("y", posY);
                m.putInt("shape", shape);
                emit("ftMoved", m);
            }
        } else {
            placeToolbar(posX, posY);
        }
        wm().updateViewLayout(toolbar, toolbarParams);
        updateDisabledAreas();
    }

    @SuppressWarnings("deprecation")
    private void attachToolbar() {
        if (!Settings.canDrawOverlays(ctx())) {
            Log.w(TAG, "no permission to draw over other apps");
        }
        if (toolbar == null) {
            toolbar = new ToolbarView(ctx(), new ToolbarView.Listener() {
                @Override
                public void onButtonTap(String button) {
                    WritableMap m = Arguments.createMap();
                    m.putString("button", button);
                    emit("ftTap", m);
                }

                @Override
                public void onDragStart() {
                    closeMenu();
                    dragW = toolbar.viewWidth();
                    dragH = toolbar.viewHeight();
                    toolbarDragX = toolbarParams.x;
                    toolbarDragY = toolbarParams.y;
                    beginDrag();
                }

                @Override
                public void onDragMove(int x, int y) {
                    toolbarDragX = x;
                    toolbarDragY = y;
                    if (shapeMode == 2) reshape(dragBox(x, y), false); // changes as it goes
                    else placeToolbar(x, y);
                    queueDragMove();
                }

                @Override
                public void onPenNear(boolean near) {
                    penOverToolbar = near;
                    updateDisabledAreas();
                }

                @Override
                public void onHoldSettings() {
                    WritableMap m = Arguments.createMap();
                    m.putString("button", "settingsHold");
                    emit("ftTap", m);
                }

                @Override
                public void onDragEnd() {
                    // On release: the shape for where it was dropped, and the magnet if it's on.
                    reshape(dragBox(toolbarDragX, toolbarDragY), true);
                    endDrag();
                    posX = toolbarParams.x;
                    posY = toolbarParams.y;
                    updateDisabledAreas();
                    WritableMap m = Arguments.createMap();
                    m.putInt("x", posX);
                    m.putInt("y", posY);
                    m.putInt("shape", shape);
                    emit("ftMoved", m);
                }
            });
        }
        toolbar.setPenType(penType);
        toolbar.setPenColor(penColor);
        toolbar.setEraserRegion(eraserRegion);
        toolbar.setActiveTool(activeTool);
        toolbar.setHoldForSettings(holdSettings);
        toolbar.setCustoms(customsJson);
        toolbar.setShape(fixedShape >= 0 ? fixedShape : shape);
        toolbar.configure(sizeLevel, showSettings, moveMode, penLabel);
        int type = Build.VERSION.SDK_INT >= 26
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;
        toolbarParams = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS, // may sit flush with the edge
                PixelFormat.TRANSLUCENT);
        toolbarParams.gravity = Gravity.TOP | Gravity.START;
        if (posY != UNSET && fixedShape < 0) toolbar.setTailUp(posY + toolbar.viewHeight() / 2 > screenSize()[1] / 2);
        placeToolbar(posX, posY);
        try {
            wm().addView(toolbar, toolbarParams);
            toolbarAttached = true;
            updateDisabledAreas();
            Log.i(TAG, "toolbar shown at " + toolbarParams.x + "," + toolbarParams.y);
        } catch (Exception e) {
            Log.e(TAG, "could not show toolbar: " + e);
            toolbarAttached = false;
        }
    }

    private void detachToolbar() {
        endDrag(); // a drag cut off by hiding the toolbar must not leave fast mode on
        closeMenu();
        try {
            wm().removeView(toolbar);
        } catch (Exception e) {
            Log.w(TAG, "remove toolbar: " + e);
        }
        toolbarAttached = false;
        penOverToolbar = false;
        lastAreas = new ArrayList<Rect>().toString(); // the clear below leaves no areas
        areas.execute(HostPen::clearDisabledAreas); // same lane as updates, so it always comes last
    }

    // ------------------------------------------------------------------ shape near edges
    // Within EDGE_ZONE_MM of the left or right edge the toolbar becomes a column, of the top or
    // bottom edge a row, and of two edges at once a corner elbow; elsewhere it's the diamond. The
    // zones are judged by the box the finger is dragging (the size the toolbar had when the drag
    // started), so a shape change mid-drag can't flip back and forth. The new shape keeps the side
    // that is near an edge where it was (or its centre, away from edges). With the magnet on, a
    // release in a zone moves it flush against the edge(s): its outline touches the screen edge.

    private static final float EDGE_ZONE_MM = 15f;
    private int toolbarDragX, toolbarDragY;

    private int mm(float v) {
        return Math.round(v / 25.4f * ctx().getResources().getDisplayMetrics().xdpi);
    }

    /** The dragged box at x/y, kept on screen. */
    private Rect dragBox(int x, int y) {
        int[] s = screenSize();
        x = Math.max(0, Math.min(s[0] - dragW, x));
        y = Math.max(0, Math.min(s[1] - dragH, y));
        return new Rect(x, y, x + dragW, y + dragH);
    }

    /** Pick the shape for box r, switch to it and place it. snap: apply the magnet (release only). */
    private void reshape(Rect r, boolean snap) {
        int[] s = screenSize();
        int zone = mm(EDGE_ZONE_MM);
        boolean left = r.left < zone, right = s[0] - r.right < zone;
        boolean top = r.top < zone, bottom = s[1] - r.bottom < zone;
        int next = autoShape(left, right, top, bottom, s[1] >= s[0]);
        if (fixedShape >= 0) {
            next = fixedShape; // a shape chosen in Settings never changes
        } else {
            if (shapeMode == 1 && !snap) next = toolbar.shape(); // "when released": not mid-drag
            shape = next;
        }
        // A compact shape's tail of extra buttons points toward the middle of the screen (set on
        // release only, so it doesn't flip while dragging).
        if (snap && fixedShape < 0) toolbar.setTailUp(r.centerY() > s[1] / 2);
        toolbar.setShape(next);
        int w = toolbar.viewWidth(), h = toolbar.viewHeight();
        int x = left ? r.left : right ? r.right - w : r.centerX() - w / 2;
        int y = top ? r.top : bottom ? r.bottom - h : r.centerY() - h / 2;
        if (snap && magnet) {
            int in = toolbar.edgeInset(); // the window's clear border, so the outline itself touches
            if (left) x = -in;
            else if (right) x = s[0] - w + in;
            if (top) y = -in;
            else if (bottom) y = s[1] - h + in;
        }
        placeToolbar(x, y);
    }

    /**
     * Automatic's shape for the zones the toolbar is in. Normal: diamond in the middle, a row or
     * column along an edge, a Full corner in a corner. Alternate: wide diamond in the middle,
     * Tetris along an edge (long row against it), and in a corner the L or J whose long arm runs
     * along the screen's longer edge.
     */
    private int autoShape(boolean left, boolean right, boolean top, boolean bottom, boolean portrait) {
        if ((left || right) && (top || bottom)) {
            if (!autoAlt) return ToolbarView.shapeOf(ToolbarView.FAM_CORNER, top ? (left ? 0 : 1) : (left ? 3 : 2));
            boolean tl = top && left, tr = top && right, bl = bottom && left;
            if (portrait) {
                if (bl) return ToolbarView.shapeOf(ToolbarView.FAM_L, 0);
                if (tr) return ToolbarView.shapeOf(ToolbarView.FAM_L, 2);
                return ToolbarView.shapeOf(ToolbarView.FAM_J, tl ? 2 : 0);
            }
            if (tl) return ToolbarView.shapeOf(ToolbarView.FAM_L, 1);
            if (bl) return ToolbarView.shapeOf(ToolbarView.FAM_J, 1);
            if (tr) return ToolbarView.shapeOf(ToolbarView.FAM_J, 3);
            return ToolbarView.shapeOf(ToolbarView.FAM_L, 3);
        }
        if (left || right) {
            return autoAlt ? ToolbarView.shapeOf(ToolbarView.FAM_TETRIS, left ? 1 : 3)
                    : ToolbarView.shapeOf(ToolbarView.FAM_LINE, 1);
        }
        if (top || bottom) {
            return autoAlt ? ToolbarView.shapeOf(ToolbarView.FAM_TETRIS, top ? 2 : 0)
                    : ToolbarView.shapeOf(ToolbarView.FAM_LINE, 0);
        }
        return ToolbarView.shapeOf(autoAlt ? ToolbarView.FAM_WIDE : ToolbarView.FAM_DIAMOND, 0);
    }

    /** Position the window at x/y (or the default spot), kept fully on screen. */
    private void placeToolbar(int x, int y) {
        int[] s = screenSize();
        int w = toolbar.viewWidth(), h = toolbar.viewHeight();
        float dp = ctx().getResources().getDisplayMetrics().density;
        if (x == UNSET || y == UNSET) {
            x = s[0] - w - Math.round(24 * dp);
            y = Math.round(s[1] * 0.4f);
        }
        // The window may hang over the screen edge by its clear border, so the outline can touch it.
        int in = toolbar.edgeInset();
        x = Math.max(-in, Math.min(s[0] - w + in, x));
        y = Math.max(-in, Math.min(s[1] - h + in, y));
        toolbarParams.x = x;
        toolbarParams.y = y;
        toolbar.setWindowPosition(x, y);
    }

    // ------------------------------------------------------------------ dragging (main thread)
    // While a finger drags the toolbar, the screen runs in its fast refresh mode so the toolbar
    // keeps up with the finger. Moves are coalesced: only the latest position is drawn, so a busy
    // screen skips stale positions instead of catching up on them. Fast mode switches off on
    // release, when the toolbar is removed, or FAST_SAFETY_MS after the last move.

    private static final long FAST_SAFETY_MS = 3000;
    private boolean dragMoveQueued = false;
    private final Runnable fastSafetyOff = () -> EinkFast.set(ctx(), false);

    private final Runnable applyDragMove = () -> {
        dragMoveQueued = false;
        try {
            if (toolbarAttached) wm().updateViewLayout(toolbar, toolbarParams);
        } catch (Exception e) {
            Log.w(TAG, "drag move: " + e);
        }
    };

    private void queueDragMove() {
        main.removeCallbacks(fastSafetyOff);
        main.postDelayed(fastSafetyOff, FAST_SAFETY_MS);
        if (dragMoveQueued) return;
        dragMoveQueued = true;
        main.post(applyDragMove);
    }

    private void beginDrag() {
        EinkFast.set(ctx(), true);
        main.removeCallbacks(fastSafetyOff);
        main.postDelayed(fastSafetyOff, FAST_SAFETY_MS);
    }

    private void endDrag() {
        main.removeCallbacks(applyDragMove);
        dragMoveQueued = false;
        main.removeCallbacks(fastSafetyOff);
        if (toolbarAttached && toolbar != null) {
            try {
                wm().updateViewLayout(toolbar, toolbarParams); // the final position, if still queued
            } catch (Exception e) {
                Log.w(TAG, "place toolbar: " + e);
            }
        }
        EinkFast.set(ctx(), false);
    }

    private Rect toolbarRect() {
        return new Rect(toolbarParams.x, toolbarParams.y,
                toolbarParams.x + toolbar.viewWidth(), toolbarParams.y + toolbar.viewHeight());
    }

    /** Tell NOTE not to ink under the toolbar (and the open menu). */
    private void updateDisabledAreas() {
        if (!toolbarAttached) return;
        final List<Rect> rects = new ArrayList<>();
        // Only a stroke that starts on the toolbar or a panel is stopped: each area turns on while
        // the pen hovers over it, so a line drawn from the page keeps inking underneath.
        if (penOverToolbar) rects.add(toolbarRect());
        if (menu != null && penOverMenu) rects.add(new Rect(menuRect));
        String key = rects.toString();
        if (key.equals(lastAreas)) return;
        lastAreas = key;
        areas.execute(() -> {
            boolean ok = HostPen.setDisabledAreas(rects);
            if (!ok) Log.w(TAG, "could not set no-ink areas");
        });
    }

    // ------------------------------------------------------------------ menu window (main thread)

    @SuppressWarnings("deprecation")
    private void openMenu(String json) {
        if (menu != null && toolbarAttached) {
            // A panel is already open: swap its contents in place instead of closing and
            // reopening the window, which made the panel blink on e-ink.
            menu.setEntries(json);
            placeMenu();
            try {
                wm().updateViewLayout(menu, menuParams);
            } catch (Exception e) {
                Log.w(TAG, "update menu: " + e);
            }
            menu.post(this::updateDisabledAreas);
            return;
        }
        closeMenu(false);
        if (!toolbarAttached) return;
        float scale = SCALES[Math.max(0, Math.min(2, sizeLevel))];
        menu = new OptionMenu(ctx(), scale, json, new OptionMenu.Listener() {
            @Override
            public void onOption(String id) {
                WritableMap m = Arguments.createMap();
                m.putString("id", id);
                emit("ftOption", m);
            }

            @Override
            public void onPenNear(boolean near) {
                penOverMenu = near;
                updateDisabledAreas();
            }

            @Override
            public void onOutsideTouch(float x, float y) {
                // A touch on the toolbar is handled by its tap (JS decides); anything else closes.
                int sx = Math.round(x) + menuParams.x, sy = Math.round(y) + menuParams.y;
                if (toolbarAttached && toolbarRect().contains(sx, sy)) return;
                closeMenu();
                emit("ftMenuClosed", Arguments.createMap());
            }
        });
        int type = Build.VERSION.SDK_INT >= 26
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;
        menuParams = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                        | WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH,
                PixelFormat.TRANSLUCENT);
        menuParams.gravity = Gravity.TOP | Gravity.START;
        placeMenu();
        penOverMenu = false;
        try {
            wm().addView(menu, menuParams);
            menu.post(this::updateDisabledAreas);
        } catch (Exception e) {
            Log.e(TAG, "could not show menu: " + e);
            menu = null;
        }
    }

    /** Size the panel to its contents and put it beside the toolbar, fully on screen. */
    private void placeMenu() {
        menu.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED);
        int mw = menu.getMeasuredWidth(), mh = menu.getMeasuredHeight();
        int[] s = screenSize();
        float dp = ctx().getResources().getDisplayMetrics().density;
        int gap = Math.round(8 * dp);
        Rect t = toolbarRect();
        int x, y;
        if (t.width() > t.height() * 3 / 2) {
            // A wide toolbar (usually along the top or bottom edge): the panel opens below or above.
            x = Math.max(0, Math.min(s[0] - mw, t.left));
            y = t.centerY() < s[1] / 2 ? t.bottom + gap : t.top - gap - mh;
        } else {
            // Beside it, on the side with room (away from a left or right edge).
            x = t.right + gap;
            if (x + mw > s[0]) x = t.left - gap - mw;
            x = Math.max(0, Math.min(s[0] - mw, x));
            y = t.top;
        }
        y = Math.max(0, Math.min(s[1] - mh, y));
        menuParams.x = x;
        menuParams.y = y;
        menuRect.set(x, y, x + mw, y + mh);
    }

    private void closeMenu() {
        closeMenu(true);
    }

    /**
     * Remove the options panel. The pen is let back into its area first (so writing there works
     * the moment the panel goes), then the window is removed. unblock=false when the panel is only
     * being replaced by a new one, which sends its own area.
     */
    private void closeMenu(boolean unblock) {
        if (menu == null) return;
        OptionMenu closing = menu;
        menu = null;
        closing.forgetPen();
        penOverMenu = false;
        if (unblock) updateDisabledAreas();
        try {
            wm().removeView(closing);
        } catch (Exception e) {
            Log.w(TAG, "remove menu: " + e);
        }
    }

    @Override
    public void invalidate() {
        watching = false;
        if (hostLog != null) hostLog.stop();
        main.post(() -> {
            if (toolbarAttached) detachToolbar();
        });
        super.invalidate();
    }
}
