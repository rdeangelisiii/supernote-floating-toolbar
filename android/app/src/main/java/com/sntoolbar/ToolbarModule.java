package com.sntoolbar;

import android.app.ActivityManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;

import androidx.annotation.NonNull;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.bridge.ReadableArray;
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

    /** The Freeform layout (each button on its own) takes the toolbar's place while freeJson isn't empty. */
    private FreeToolbar free;
    private String freeJson = "";

    private OptionMenu menu;
    private WindowManager.LayoutParams menuParams;

    private boolean enabled;
    private volatile boolean noteInFront;
    private int sizeLevel = 1;
    private boolean showSettings = true;
    private String tools = "pen,lasso,eraser"; // which of them are on the toolbar
    private int moveMode = ToolbarView.MOVE_DRAG;
    private boolean holdSettings = true;
    private boolean tabSettings = false; // a double tap on the pull tab opens and closes Settings
    /** Automatic shape changes near edges: 1 when released, 2 while dragging. */
    private int shapeMode = 1;
    /** A shape chosen in Settings (ToolbarView.shapeOf(family, turn)), or -1 for Automatic. */
    private int fixedShape = -1;
    private boolean autoRotate = false; // a fixed shape turns to fit the edge or corner it's near
    private int rotatedShape = -1; // Auto rotate: the turn the fixed shape has now

    /** The shape to show: Automatic's, the fixed one, or the fixed one as Auto rotate turned it. */
    private int shownShape() {
        if (fixedShape < 0) return shape;
        if (autoRotate && rotatedShape >= 0 && rotatedShape / 4 == fixedShape / 4) return rotatedShape;
        return fixedShape;
    }
    /** Automatic uses the alternate shapes: wide diamond, Tetris and L/J instead of diamond, line and corner. */
    private boolean autoAlt = false;
    private int autoTurn = 0; // Automatic: the middle shape's quarter turns
    /** The custom buttons as JS describes them (JSON list, see ToolbarView.setCustoms). */
    private String customsJson = "[]";
    /** The user's own shapes (JSON, see ToolbarView.setUserDesign). */
    private String userDesignJson = "{}";
    /** Magnet: a toolbar released near an edge or corner clicks against it. */
    private boolean magnet = false;
    private boolean topGap = false;  // keep TOP_GAP_MM between the toolbar and the top edge
    private boolean dragTabOn = true; // a pull tab under the toolbar while it sits at the top
    private boolean pullTabAlways = false; // the pull tab everywhere, not only at the top
    /** The toolbar's current Automatic shape (ToolbarView.shapeOf), remembered with its position. */
    private int shape = ToolbarView.SHAPE_DIAMOND;
    /** Toolbar size when the drag started: the zones are judged by this box under the finger. */
    private int dragW, dragH;
    private boolean penOverToolbar = false;
    private boolean penOverMenu = false;
    private final Rect menuRect = new Rect();
    private int menuDragX, menuDragY; // where the panel was when its grip drag started
    private String lastAreas = null; // what was last sent, to skip repeat binder calls
    private boolean penDragInkBlock = false; // the pen is dragging the toolbar from its tab
    private boolean penOnTabBlock = false;   // the pen is over the drag tab (hovering or touching)
    private boolean previewShown = false;    // Back's page preview covers the screen
    private boolean settingsInkBlock = false; // the Settings screen is open: no ink on the note under it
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
        if (cfg.hasKey("tools")) tools = cfg.getString("tools");
        if (cfg.hasKey("moveMode")) moveMode = cfg.getInt("moveMode");
        if (cfg.hasKey("holdSettings")) holdSettings = cfg.getBoolean("holdSettings");
        if (cfg.hasKey("tabSettings")) tabSettings = cfg.getBoolean("tabSettings");
        if (cfg.hasKey("shapeMode")) shapeMode = cfg.getInt("shapeMode");
        if (cfg.hasKey("fixedShape")) fixedShape = cfg.getInt("fixedShape");
        if (cfg.hasKey("autoAlt")) autoAlt = cfg.getBoolean("autoAlt");
        if (cfg.hasKey("autoRotate")) autoRotate = cfg.getBoolean("autoRotate");
        if (cfg.hasKey("autoTurn")) autoTurn = cfg.getInt("autoTurn") & 3;
        if (cfg.hasKey("customs")) customsJson = cfg.getString("customs");
        if (cfg.hasKey("userDesign")) userDesignJson = cfg.getString("userDesign");
        if (cfg.hasKey("free")) freeJson = cfg.getString("free");
        if (cfg.hasKey("magnet")) magnet = cfg.getBoolean("magnet");
        if (cfg.hasKey("topGap")) topGap = cfg.getBoolean("topGap");
        if (cfg.hasKey("dragTab")) dragTabOn = cfg.getBoolean("dragTab");
        if (cfg.hasKey("pullTab")) pullTabAlways = cfg.getBoolean("pullTab");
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
            if (free != null) free.setActiveTool(activeTool);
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
                toolbar.setTabSettings(tabSettings);
                toolbar.setUserDesign(userDesignJson);
                toolbar.setTools(tools);
                toolbar.setCustoms(customsJson);
                toolbar.setShape(shownShape());
                toolbar.configure(sizeLevel, showSettings, moveMode, penLabel);
            }
            if (freeShown()) configureFree();
        });
    }

    /** Eraser button icon: the Region Eraser's (true) or the regular eraser's. */
    @ReactMethod
    public void setEraserRegion(boolean region) {
        eraserRegion = region;
        main.post(() -> {
            if (toolbar != null) toolbar.setEraserRegion(region);
            if (free != null) free.setEraserRegion(region);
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

    // ------------------------------------------------------------------ Test menu

    /**
     * The Rotate custom button on Automatic. Middle of the screen: resolves "middle" (JS turns the
     * shape). Along an edge: jumps to the opposite edge. In a corner: to the other corner on the
     * same (top or bottom) edge. The shape follows the new spot as if dropped there.
     */
    @ReactMethod
    public void autoRotate(Promise p) {
        main.post(() -> {
            if (!toolbarAttached || toolbar == null) {
                p.resolve("hidden");
                return;
            }
            int[] s = screenSize();
            int zone = mm(EDGE_ZONE_MM);
            Rect r = toolbarRect();
            boolean left = r.left < zone, right = s[0] - r.right < zone;
            boolean top = r.top < zone, bottom = s[1] - r.bottom < zone;
            boolean side = left || right, end = top || bottom;
            if (!side && !end) {
                p.resolve("middle");
                return;
            }
            int x = r.left, y = r.top;
            if (side) x = s[0] - r.right;          // corner or side edge: mirror left <-> right
            else y = s[1] - r.bottom;              // top or bottom edge: mirror top <-> bottom
            closeMenu();
            reshape(new Rect(x, y, x + r.width(), y + r.height()), true);
            try {
                wm().updateViewLayout(toolbar, toolbarParams);
            } catch (Exception e) {
                Log.w(TAG, "rotate move: " + e);
            }
            posX = toolbarParams.x;
            posY = toolbarParams.y;
            updateDisabledAreas();
            WritableMap m = Arguments.createMap();
            m.putInt("x", posX);
            m.putInt("y", posY);
            m.putInt("shape", shape);
            emit("ftMoved", m);
            p.resolve("moved");
        });
    }

    @ReactMethod
    public void testRecordStart() {
        TestRecorder.start();
        startWatching();
        main.post(this::updateMonitor);
    }

    /** Stop recording and save; resolves with the file path (or "not saved (...)"). */
    @ReactMethod
    public void testRecordStop(Promise p) {
        new Thread(() -> {
            String r = TestRecorder.stopAndSave();
            main.post(this::updateMonitor);
            p.resolve(r);
        }, "test-save").start();
    }

    /** Test menu > Send to Claude: upload the report (+ recent system log) and a recording. */
    @ReactMethod
    public void sendToGitHub(String token, String report, String recordingPath, Promise p) {
        new Thread(() -> {
            try {
                p.resolve(GitHubSend.send(token, report, recordingPath));
            } catch (Throwable e) {
                p.reject("send", e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }, "github-send").start();
    }

    /** When the running recording started (ms), or 0: the Test menu shows it again on return. */
    @ReactMethod
    public void testRecordState(Promise p) {
        p.resolve((double) TestRecorder.startedAt());
    }

    // ------------------------------------------------------------------ Capture (test bed)
    // A screen-wide input monitor for gestures (see CaptureMonitor); kept apart from the toolbar
    // so it can move into its own plugin later. Runs while Capture is on, or while recording.

    private boolean captureOn = false;
    private CaptureMonitor capture;
    private SideBarWatcher sideBar;
    private PenLog penLog;
    private java.util.Set<String> captureEnabled = new java.util.HashSet<>();

    /** on: Capture on or off. enabled: comma-separated gesture ids set to do something. */
    @ReactMethod
    public void captureConfig(boolean on, String enabled) {
        main.post(() -> {
            captureOn = on;
            captureEnabled = new java.util.HashSet<>(java.util.Arrays.asList(enabled.split(",")));
            if (on) startWatching(); // knows when NOTE is in front, even with the toolbar off
            updateMonitor();
            if (capture != null) capture.enabled = captureEnabled;
            if (on && sideBar == null) {
                sideBar = new SideBarWatcher((g, words) -> {
                    if (!captureOn || !noteInFront) return;
                    WritableMap m = Arguments.createMap();
                    m.putString("gesture", g);
                    m.putString("words", words);
                    emit("ftCapture", m);
                });
                sideBar.start();
            } else if (!on && sideBar != null) {
                sideBar.stop();
                sideBar = null;
            }
            if (sideBar != null) sideBar.enabled = captureEnabled;
            if (on && penLog == null) {
                penLog = new PenLog((key, down, at) -> {
                    CaptureMonitor c = capture;
                    if (c != null) c.penKey(key, down, at);
                });
                penLog.start();
            } else if (!on && penLog != null) {
                penLog.stop();
                penLog = null;
            }
        });
    }

    /**
     * How close together pen tip taps are to count as a double or triple tap (ms, touch to touch; screen pixels),
     * and how long the eraser end is held close to count as brought close (ms).
     */
    @ReactMethod
    public void captureTaps(double gapMs, double nearPx, double eraserMs) {
        CaptureMonitor.eraserMs = (long) eraserMs;
        CaptureMonitor.tapGap = (long) gapMs;
        CaptureMonitor.tapNear = (float) nearPx;
    }

    /**
     * Auto-erase tap spots: the pen strokes NOTE has made since its count was `before` (-1: its log
     * hasn't told of any stroke, so not known; -2: the pen has touched the screen again since the taps).
     */
    @ReactMethod
    public void captureMarks(double before, Promise p) {
        CaptureMonitor c = capture;
        if (c == null || c.touchedSince) p.resolve(-2);
        else p.resolve(HostLog.trailsSeen ? HostLog.inks - (int) before : -1);
    }

    /** Quick use: report the next stroke on the page once it's finished (ftCapture, gesture "used"). */
    @ReactMethod
    public void captureQuick(boolean on) {
        main.post(() -> {
            if (capture == null) return;
            final CaptureMonitor c = capture;
            HostLog.trailsToo = on ? type -> c.strokeMade() : null;
            c.setQuick(on);
        });
    }

    // ------------------------------------------------------------------ Quick Tap

    /** Quick Tap is set to go back after one use somewhere: the input monitor has to run for that. */
    private boolean quickTapWatch = false;

    /** watch: see quickTapWatch. The times (ms) and the most taps that do something: see QuickTapPad. */
    @ReactMethod
    public void quickTapConfig(boolean watch, int tapMs, int pauseMs, int topTaps) {
        QuickTapPad.tapMs = tapMs;
        QuickTapPad.pauseMs = pauseMs;
        QuickTapPad.topTaps = topTaps;
        main.post(() -> {
            if (quickTapWatch == watch) return;
            quickTapWatch = watch;
            if (watch) startWatching(); // knows when NOTE is in front
            updateMonitor();
        });
    }

    /** What Quick Tap read has been dealt with: clear it (known), or show "?" first. where: "toolbar", "alone" or "try". */
    @ReactMethod
    public void quickTapDone(int id, boolean known, String where) {
        main.post(() -> {
            if ("try".equals(where)) {
                if (QuickPadView.trying != null) QuickPadView.trying.answered(id, known);
            } else if ("alone".equals(where)) {
                if (bubble != null) bubble.quickDone(id, known);
            } else {
                if (toolbar != null) toolbar.quickDone(id, known);
                if (free != null) free.quickDone(id, known);
            }
        });
    }

    // Quick Tap on its own (QuickBubble), with the toolbar or without it.
    private QuickBubble bubble;
    private boolean bubbleOn = false;    // wanted, while NOTE is in front
    private boolean penOnBubble = false; // the pen is over it or touching it: no ink anywhere

    private boolean bubbleShown() {
        return bubble != null && bubble.isUp();
    }

    /** size: 0 small, 1 medium, 2 large. moveMode: as for the toolbar. x, y: the big circle's middle, or -1. */
    @ReactMethod
    public void quickBubble(boolean on, int size, int moveMode, int x, int y) {
        if (on) startWatching();
        main.post(() -> {
            if (on && bubble == null) bubble = new QuickBubble(ctx(), wm(), bubbleListener);
            if (on) bubble.configure(size, moveMode, x, y);
            if (bubbleOn == on) return;
            bubbleOn = on;
            syncVisibility();
        });
    }

    private void showBubble() {
        if (!bubbleShown()) bubble.show();
    }

    private void hideBubble() {
        if (!bubbleShown()) return;
        if (!barShown()) closeMenu(); // a message beside it
        bubble.hide();
        lastAreas = null;
        if (areasInUse()) updateDisabledAreas();
        else areas.execute(HostPen::clearDisabledAreas);
    }

    private final QuickBubble.Listener bubbleListener = new QuickBubble.Listener() {
        @Override
        public void onPen(boolean on) {
            penOnBubble = on;
            updateDisabledAreas();
        }

        @Override
        public void onGear() {
            WritableMap m = Arguments.createMap();
            m.putString("button", "quickSettings");
            emit("ftTap", m);
        }

        @Override
        public void onDragStart() {
            closeMenu();
        }

        @Override
        public void onMoved(int x, int y) {
            WritableMap m = Arguments.createMap();
            m.putInt("x", x);
            m.putInt("y", y);
            emit("ftBubbleMoved", m);
        }

        @Override
        public void onQuickTap(int id, int taps, List<int[]> strokes) {
            WritableMap m = Arguments.createMap();
            m.putInt("id", id);
            m.putInt("taps", taps);
            m.putString("strokes", QuickPadView.json(strokes));
            m.putString("where", "alone");
            emit("ftQuickTap", m);
        }
    };

    // ------------------------------------------------------------------ Back's page preview
    // While Back opens another note, a picture of that page covers the screen at once, so the switch
    // feels instant; it goes when NOTE shows the page (JS calls previewHide), or after 5 s.

    private View previewView;

    @ReactMethod
    public void previewShow(String path, Promise p) {
        main.post(() -> {
            try {
                final android.graphics.Bitmap bmp = android.graphics.BitmapFactory.decodeFile(path);
                if (bmp == null) {
                    p.resolve("no picture");
                    return;
                }
                previewHideNow();
                final float dp = ctx().getResources().getDisplayMetrics().density;
                View v = new View(ctx()) {
                    @Override
                    protected void onDraw(android.graphics.Canvas c) {
                        c.drawColor(0xFFFFFFFF);
                        float s = getWidth() / (float) bmp.getWidth();
                        c.save();
                        c.scale(s, s);
                        c.drawBitmap(bmp, 0, 0, new android.graphics.Paint(android.graphics.Paint.FILTER_BITMAP_FLAG));
                        c.restore();
                        android.graphics.Paint t = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                        t.setTextSize(14 * dp);
                        String label = "Loading\u2026";
                        float w = t.measureText(label), pad = 8 * dp;
                        float x = getWidth() - w - 3 * pad, y = getHeight() - 3 * pad;
                        t.setColor(0xFFFFFFFF);
                        c.drawRoundRect(x - pad, y - 14 * dp - pad / 2, x + w + pad, y + pad, 6 * dp, 6 * dp, t);
                        t.setColor(0xFF000000);
                        t.setStyle(android.graphics.Paint.Style.STROKE);
                        t.setStrokeWidth(dp);
                        c.drawRoundRect(x - pad, y - 14 * dp - pad / 2, x + w + pad, y + pad, 6 * dp, 6 * dp, t);
                        t.setStyle(android.graphics.Paint.Style.FILL);
                        c.drawText(label, x, y, t);
                    }

                    @Override
                    public boolean onTouchEvent(MotionEvent ev) {
                        return true; // nothing reaches the loading page underneath
                    }
                };
                int type = Build.VERSION.SDK_INT >= 26
                        ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                        : WindowManager.LayoutParams.TYPE_PHONE;
                WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                        WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT, type,
                        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
                                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                        PixelFormat.OPAQUE);
                lp.gravity = Gravity.TOP | Gravity.START;
                wm().addView(v, lp);
                previewView = v;
                previewShown = true;
                lastAreas = null;
                updateDisabledAreas();
                main.removeCallbacks(previewTimeout);
                main.postDelayed(previewTimeout, 5000);
                p.resolve(true);
            } catch (Exception e) {
                p.resolve("preview failed: " + e);
            }
        });
    }

    private final Runnable previewTimeout = this::previewHideNow;

    @ReactMethod
    public void previewHide() {
        main.post(this::previewHideNow);
    }

    private void previewHideNow() {
        main.removeCallbacks(previewTimeout);
        if (previewView != null) {
            try {
                wm().removeView(previewView);
            } catch (Exception ignored) {
            }
            previewView = null;
        }
        if (previewShown) {
            previewShown = false;
            lastAreas = null;
            if (areasInUse()) updateDisabledAreas();
            else areas.execute(HostPen::clearDisabledAreas);
        }
    }

    private void showMagAgain() {
        if (magWin != null) magWin.setHidden(false);
    }

    private final Runnable magBack = this::showMagAgain;

    /** Settings open: block ink on the whole screen (NOTE's own block can be replaced by ours). */
    @ReactMethod
    public void setSettingsInkBlock(boolean on) {
        main.post(() -> {
            if (settingsInkBlock == on) return;
            settingsInkBlock = on;
            // MagWrite's windows would show over Settings. They come back once it has closed.
            main.removeCallbacks(magBack);
            if (on) {
                if (magWin != null) magWin.setHidden(true);
            } else main.postDelayed(magBack, 400);
            lastAreas = null;
            if (areasInUse()) updateDisabledAreas();
            else areas.execute(HostPen::clearDisabledAreas);
        });
    }

    // ------------------------------------------------------------------ MagWrite
    // The box itself is MagWriteWindow; the page picture and page changes are in src/magwrite.ts.

    private volatile MagWriteWindow magWin; // read on the capture thread too
    private boolean magLeaving = false; // a stroke in MagWrite's box is going past its edge
    private boolean magFrameBlock = false; // the pen is over MagWrite's frame or the box's move button (hovering or touching)
    private volatile Rect magRect = null; // MagWrite's writing box: no ink there while it's open

    // ------------------------------------------------------------------ Insert
    // Pictures for Insert: any image Android can read (PNG, JPG, WEBP, BMP, GIF's first frame,
    // HEIC where supported) is shrunk to fit and saved as a PNG; PDF pages are drawn with
    // Android's PDF renderer. The page chooser is PagePickerWindow.

    private PagePickerWindow picker;
    private boolean pickerShown = false;

    private static Bitmap fitBitmap(Bitmap b, int maxW, int maxH) {
        float s = Math.min(1f, Math.min(maxW / (float) b.getWidth(), maxH / (float) b.getHeight()));
        if (s >= 1f) return b;
        Bitmap out = Bitmap.createScaledBitmap(b, Math.max(1, Math.round(b.getWidth() * s)), Math.max(1, Math.round(b.getHeight() * s)), true);
        if (out != b) b.recycle();
        return out;
    }

    private static String savePng(Bitmap b, String dst) throws java.io.IOException {
        java.io.File f = new java.io.File(dst);
        java.io.File dir = f.getParentFile();
        if (dir != null && !dir.isDirectory()) dir.mkdirs();
        // White behind see-through parts, so they don't print black on the page.
        Bitmap flat = Bitmap.createBitmap(b.getWidth(), b.getHeight(), Bitmap.Config.ARGB_8888);
        android.graphics.Canvas c = new android.graphics.Canvas(flat);
        c.drawColor(0xFFFFFFFF);
        c.drawBitmap(b, 0, 0, null);
        try (java.io.FileOutputStream out = new java.io.FileOutputStream(f)) {
            flat.compress(Bitmap.CompressFormat.PNG, 100, out);
        } finally {
            flat.recycle();
        }
        return f.getAbsolutePath();
    }

    /**
     * A finger double-tap at (x, y) on the screen, to open a new text box for typing (NOTE opens a
     * box on a double-tap). Unofficial: tries the system's test instrumentation, then the "input"
     * shell command. Resolves "ok: …" or "refused: …" with what each try said.
     */
    @ReactMethod
    public void injectDoubleTap(double x, double y, Promise p) {
        new Thread(() -> {
            StringBuilder why = new StringBuilder();
            try {
                android.app.Instrumentation in = new android.app.Instrumentation();
                for (int i = 0; i < 2; i++) {
                    long t = android.os.SystemClock.uptimeMillis();
                    android.view.MotionEvent down = android.view.MotionEvent.obtain(t, t, android.view.MotionEvent.ACTION_DOWN, (float) x, (float) y, 0);
                    down.setSource(android.view.InputDevice.SOURCE_TOUCHSCREEN);
                    in.sendPointerSync(down);
                    android.view.MotionEvent up = android.view.MotionEvent.obtain(t, t + 40, android.view.MotionEvent.ACTION_UP, (float) x, (float) y, 0);
                    up.setSource(android.view.InputDevice.SOURCE_TOUCHSCREEN);
                    in.sendPointerSync(up);
                    down.recycle();
                    up.recycle();
                    if (i == 0) Thread.sleep(90);
                }
                p.resolve("ok: instrumentation");
                return;
            } catch (Throwable e) {
                why.append("instrumentation: ").append(e.getClass().getSimpleName()).append(' ').append(e.getMessage());
            }
            try {
                int code = 0;
                for (int i = 0; i < 2 && code == 0; i++) {
                    Process pr = Runtime.getRuntime().exec(new String[]{"input", "tap", String.valueOf((int) x), String.valueOf((int) y)});
                    code = pr.waitFor();
                    if (i == 0) Thread.sleep(60);
                }
                if (code == 0) {
                    p.resolve("ok: input command (" + why + ")");
                    return;
                }
                why.append("; input command: exit ").append(code);
            } catch (Throwable e) {
                why.append("; input command: ").append(e.getClass().getSimpleName()).append(' ').append(e.getMessage());
            }
            p.resolve("refused: " + why);
        }).start();
    }

    /** How long the last prepareImage took, step by step (for Diagnostics). */
    private static volatile String prepTiming = "not used yet";

    /** Whether prepareImage may save photos as JPEG (turned off if NOTE refuses one). */
    private static volatile boolean jpegOk = true;

    @ReactMethod
    public void setPrepareJpeg(boolean ok) {
        jpegOk = ok;
    }

    @ReactMethod
    public void prepareTiming(Promise p) {
        p.resolve(prepTiming);
    }

    /**
     * An image file, shrunk to fit maxW x maxH, saved at dst. Decoded straight to its final size;
     * a photo (no see-through parts) is saved as JPEG (much faster than PNG) next to dst with a .jpg
     * name. Resolves the saved path or "error: …".
     */
    @ReactMethod
    public void prepareImage(String src, String dst, double maxW, double maxH, Promise p) {
        new Thread(() -> {
            try {
                long t0 = System.currentTimeMillis();
                Bitmap b = null;
                if (Build.VERSION.SDK_INT >= 28) {
                    try {
                        android.graphics.ImageDecoder.Source source = android.graphics.ImageDecoder.createSource(new java.io.File(src));
                        b = android.graphics.ImageDecoder.decodeBitmap(source, (decoder, info, s) -> {
                            decoder.setAllocator(android.graphics.ImageDecoder.ALLOCATOR_SOFTWARE);
                            int w = info.getSize().getWidth(), h = info.getSize().getHeight();
                            float k = Math.min(1f, Math.min((float) maxW / w, (float) maxH / h));
                            if (k < 1f) decoder.setTargetSize(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
                        });
                    } catch (Throwable e) {
                        b = null;
                    }
                }
                if (b == null) {
                    BitmapFactory.Options o = new BitmapFactory.Options();
                    o.inJustDecodeBounds = true;
                    BitmapFactory.decodeFile(src, o);
                    int sample = 1;
                    while (o.outWidth / (sample * 2) >= maxW && o.outHeight / (sample * 2) >= maxH) sample *= 2;
                    o = new BitmapFactory.Options();
                    o.inSampleSize = sample;
                    b = BitmapFactory.decodeFile(src, o);
                }
                if (b == null) {
                    p.resolve("error: this picture can't be read");
                    return;
                }
                long t1 = System.currentTimeMillis();
                b = fitBitmap(b, (int) maxW, (int) maxH);
                long t2 = System.currentTimeMillis();
                String out;
                String kind;
                if (jpegOk && !b.hasAlpha()) {
                    try {
                        out = saveJpeg(b, dst.replaceAll("\\.png$", "") + ".jpg");
                        kind = "JPEG";
                    } catch (Throwable e) {
                        out = savePng(b, dst);
                        kind = "PNG (JPEG failed: " + e.getMessage() + ")";
                    }
                } else {
                    out = savePng(b, dst);
                    kind = "PNG (see-through)";
                }
                long t3 = System.currentTimeMillis();
                prepTiming = "decode " + (t1 - t0) + " ms, fit " + (t2 - t1) + " ms, save " + kind + " " + (t3 - t2) + " ms, " + b.getWidth() + "x" + b.getHeight();
                b.recycle();
                p.resolve(out);
            } catch (Throwable e) {
                p.resolve("error: " + e.getMessage());
            }
        }).start();
    }

    private static String saveJpeg(Bitmap b, String dst) throws java.io.IOException {
        java.io.File f = new java.io.File(dst);
        java.io.File dir = f.getParentFile();
        if (dir != null && !dir.isDirectory()) dir.mkdirs();
        try (java.io.FileOutputStream out = new java.io.FileOutputStream(f)) {
            if (!b.compress(Bitmap.CompressFormat.JPEG, 92, out)) throw new java.io.IOException("compress refused");
        }
        return f.getAbsolutePath();
    }

    /** How many pages a PDF has (0 if it can't be opened). */
    @ReactMethod
    public void pdfPageCount(String path, Promise p) {
        try (android.os.ParcelFileDescriptor fd = android.os.ParcelFileDescriptor.open(new java.io.File(path), android.os.ParcelFileDescriptor.MODE_READ_ONLY);
             android.graphics.pdf.PdfRenderer r = new android.graphics.pdf.PdfRenderer(fd)) {
            p.resolve(r.getPageCount());
        } catch (Throwable e) {
            p.resolve(0);
        }
    }

    /** Draw a PDF page to fit maxW x maxH, saved as PNG at dst. Resolves dst or "error: …". */
    @ReactMethod
    public void renderPdfPage(String path, double page, String dst, double maxW, double maxH, Promise p) {
        new Thread(() -> {
            try (android.os.ParcelFileDescriptor fd = android.os.ParcelFileDescriptor.open(new java.io.File(path), android.os.ParcelFileDescriptor.MODE_READ_ONLY);
                 android.graphics.pdf.PdfRenderer r = new android.graphics.pdf.PdfRenderer(fd)) {
                try (android.graphics.pdf.PdfRenderer.Page pg = r.openPage((int) page)) {
                    float s = (float) Math.min(maxW / pg.getWidth(), maxH / pg.getHeight());
                    Bitmap b = Bitmap.createBitmap(Math.max(1, Math.round(pg.getWidth() * s)), Math.max(1, Math.round(pg.getHeight() * s)), Bitmap.Config.ARGB_8888);
                    b.eraseColor(0xFFFFFFFF);
                    pg.render(b, null, null, android.graphics.pdf.PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    p.resolve(savePng(b, dst));
                    b.recycle();
                }
            } catch (Throwable e) {
                p.resolve("error: " + e.getMessage());
            }
        }).start();
    }

    /**
     * Split text into page-sized parts: each part fills a box widthPx wide and at most heightPx
     * tall, laid out with the given font file and size (as NOTE lays out its text boxes). At most
     * maxParts parts; the last one may hold the rest when the text is longer.
     */
    @ReactMethod
    public void splitText(String text, String fontPath, double sizePx, double widthPx, double heightPx, double maxParts, Promise p) {
        try {
            android.text.TextPaint paint = new android.text.TextPaint(android.graphics.Paint.ANTI_ALIAS_FLAG);
            try {
                java.io.File f = new java.io.File(fontPath);
                if (f.exists()) paint.setTypeface(android.graphics.Typeface.createFromFile(f));
            } catch (Throwable ignored) {
                // the default font
            }
            paint.setTextSize((float) sizePx);
            int width = Math.max(10, (int) widthPx);
            com.facebook.react.bridge.WritableArray out = Arguments.createArray();
            String rest = text;
            int parts = 0;
            while (!rest.isEmpty() && parts < (int) maxParts) {
                android.text.StaticLayout lay = android.text.StaticLayout.Builder
                        .obtain(rest, 0, rest.length(), paint, width)
                        .setIncludePad(true)
                        .build();
                int lines = lay.getLineCount();
                int fit = 0;
                while (fit < lines && lay.getLineBottom(fit) <= heightPx) fit++;
                if (fit <= 0) fit = 1;
                int end = fit >= lines || parts == (int) maxParts - 1 ? rest.length() : lay.getLineEnd(fit - 1);
                out.pushString(rest.substring(0, end).replaceAll("\\s+$", ""));
                rest = rest.substring(end).replaceAll("^\\n+", "");
                parts++;
            }
            p.resolve(out);
        } catch (Throwable e) {
            p.reject("split", String.valueOf(e.getMessage()));
        }
    }

    /**
     * Test: every file under the given folders (name, size, last change), one per line, at most
     * maxLines. Folders the plugin may not read say so.
     */
    @ReactMethod
    public void listFolders(com.facebook.react.bridge.ReadableArray dirs, double maxLines, Promise p) {
        java.util.List<String> list = new java.util.ArrayList<>();
        for (int i = 0; i < dirs.size(); i++) list.add(dirs.getString(i));
        new Thread(() -> {
            // Every file under the folders, newest first, with size and time. Never throws: Android
            // may refuse a folder (a SecurityException once crashed the plugin host).
            StringBuilder sb = new StringBuilder();
            try {
                java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.US);
                for (String d : list) {
                    sb.append("[").append(d).append("] ");
                    try {
                        java.io.File dir = new java.io.File(d);
                        if (!dir.exists()) {
                            sb.append("not found (or not visible to the plugin)\n");
                            continue;
                        }
                        if (!dir.canRead()) {
                            sb.append("not readable by the plugin\n");
                            continue;
                        }
                        java.util.List<java.io.File> files = new java.util.ArrayList<>();
                        java.util.List<String> refused = new java.util.ArrayList<>();
                        collectFiles(dir, files, refused, 0);
                        java.util.Collections.sort(files, (x, y) -> Long.compare(y.lastModified(), x.lastModified()));
                        sb.append(files.size()).append(" files\n");
                        int base = dir.getPath().length();
                        int n = 0;
                        for (java.io.File k : files) {
                            if (n++ >= (int) maxLines) {
                                sb.append("  … (").append(files.size() - (int) maxLines).append(" more)\n");
                                break;
                            }
                            sb.append("  ").append(f.format(new java.util.Date(k.lastModified()))).append("  ")
                              .append(k.length()).append(" B  ").append(k.getPath().substring(base)).append("\n");
                        }
                        for (String r : refused) sb.append("  (can't list ").append(r.substring(Math.min(base, r.length()))).append("/)\n");
                    } catch (Throwable e) {
                        sb.append("listing failed: ").append(e).append("\n");
                    }
                }
            } catch (Throwable e) {
                sb.append("listing failed: ").append(e).append("\n");
            }
            p.resolve(sb.toString());
        }).start();
    }

    private static void collectFiles(java.io.File dir, java.util.List<java.io.File> out, java.util.List<String> refused, int depth) {
        java.io.File[] kids;
        try {
            kids = dir.listFiles();
        } catch (Throwable e) {
            kids = null;
        }
        if (kids == null) {
            refused.add(dir.getPath());
            return;
        }
        for (java.io.File k : kids) {
            if (out.size() > 20000) return;
            try {
                if (k.isDirectory()) {
                    if (depth < 10) collectFiles(k, out, refused, depth + 1);
                } else out.add(k);
            } catch (Throwable e) {
                refused.add(k.getPath());
            }
        }
    }

    /** The clipboard's text ("" when empty). Rejects when Android won't let the plugin read it. */
    @ReactMethod
    public void readClipboard(Promise p) {
        main.post(() -> {
            try {
                android.content.ClipboardManager cm =
                        (android.content.ClipboardManager) ctx().getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm == null) { p.reject("clip", "no clipboard service"); return; }
                if (!cm.hasPrimaryClip()) { p.resolve(""); return; }
                android.content.ClipData clip = cm.getPrimaryClip();
                if (clip == null || clip.getItemCount() == 0) { p.resolve(""); return; }
                CharSequence t = clip.getItemAt(0).coerceToText(ctx());
                p.resolve(t == null ? "" : t.toString());
            } catch (Throwable e) {
                p.reject("clip", String.valueOf(e.getMessage()));
            }
        });
    }

    /** A text file's contents (at most 20 000 characters). */
    @ReactMethod
    public void readTextFile(String path, Promise p) {
        try (java.io.Reader in = new java.io.InputStreamReader(new java.io.FileInputStream(path), java.nio.charset.StandardCharsets.UTF_8)) {
            StringBuilder sb = new StringBuilder();
            char[] buf = new char[4096];
            int n;
            while ((n = in.read(buf)) > 0 && sb.length() < 20000) sb.append(buf, 0, n);
            p.resolve(sb.length() > 20000 ? sb.substring(0, 20000) : sb.toString());
        } catch (Throwable e) {
            p.reject("read", e.getMessage());
        }
    }

    @ReactMethod
    public void pickerOpen(String title, double count, double start, boolean inkToo) {
        main.post(() -> {
            if (picker == null) {
                picker = new PagePickerWindow(ctx(), new PagePickerWindow.Listener() {
                    private void send(String kind, int page) {
                        WritableMap m = Arguments.createMap();
                        m.putString("kind", kind);
                        m.putInt("page", page);
                        emit("pkEvent", m);
                    }
                    @Override public void onWantPage(int page) { send("page", page); }
                    @Override public void onPick(int page, boolean handwriting) { send(handwriting ? "pickInk" : "pick", page); }
                    @Override public void onCancel() { send("cancel", -1); }
                });
            }
            try {
                picker.open(title, (int) count, (int) start, inkToo);
                pickerShown = true;
                lastAreas = null;
                updateDisabledAreas();
            } catch (Exception e) {
                WritableMap m = Arguments.createMap();
                m.putString("kind", "cancel");
                m.putInt("page", -1);
                emit("pkEvent", m);
            }
        });
    }

    @ReactMethod
    public void pickerSetPicture(double page, String path) {
        main.post(() -> {
            if (picker != null && picker.isOpen()) picker.setPicture((int) page, path);
        });
    }

    @ReactMethod
    public void pickerClose() {
        main.post(() -> {
            if (picker != null) picker.close();
            if (!pickerShown) return;
            pickerShown = false;
            lastAreas = null;
            if (areasInUse()) updateDisabledAreas();
            else areas.execute(HostPen::clearDisabledAreas);
        });
    }

    /** Copy a file (Erase All's backup of a note). Resolves true when done. */
    @ReactMethod
    public void copyFile(String src, String dst, Promise p) {
        new Thread(() -> {
            try (java.io.InputStream in = new java.io.FileInputStream(src);
                 java.io.OutputStream out = new java.io.FileOutputStream(dst)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                p.resolve(true);
            } catch (Exception e) {
                p.resolve(false);
            }
        }).start();
    }

    @ReactMethod
    public void fileExists(String path, Promise p) {
        p.resolve(new java.io.File(path).isFile());
    }

    /** Make folder dir if needed and give the full path of file name in it ("" if it can't be made). */
    @ReactMethod
    public void picturePath(String dir, String name, Promise p) {
        try {
            java.io.File d = new java.io.File(dir);
            if (!d.isDirectory()) d.mkdirs();
            p.resolve(d.isDirectory() ? new java.io.File(d, name).getAbsolutePath() : "");
        } catch (Exception e) {
            p.resolve("");
        }
    }

    @ReactMethod
    public void magOpen(double height, double zoom, double x, double y, boolean realPen, Promise p) {
        main.post(() -> {
            try {
                if (magWin == null) magWin = new MagWriteWindow(ctx(), magListener);
                magWin.setHidden(settingsInkBlock);
                magWin.open((int) height, (float) zoom, (float) x, (float) y, realPen);
                HostLog.trails = type -> main.post(() -> {
                    if (magWin != null) magWin.pageTrail(type);
                });
                updateMonitor(); // follows the pen on the page
                p.resolve(true);
            } catch (Exception e) {
                p.resolve("could not show the boxes: " + e);
            }
        });
    }

    @ReactMethod
    public void magClose() {
        main.post(() -> closeMag(null));
    }

    @ReactMethod
    public void magIsOpen(Promise p) {
        main.post(() -> p.resolve(magWin != null && magWin.isOpen()));
    }

    /** Whether the touch that began at this time (its downTime) was on one of our own windows. */
    @ReactMethod
    public void ownTouch(double downTime, Promise p) {
        p.resolve(OwnTouches.has((long) downTime));
    }

    /** For the report: how long the box takes to draw what the pen writes. */
    @ReactMethod
    public void magTiming(Promise p) {
        main.post(() -> p.resolve(magWin != null ? magWin.timing() : "not opened yet"));
    }

    /** For the report: strokes made on the page itself that the box followed. */
    @ReactMethod
    public void magPagePen(Promise p) {
        main.post(() -> p.resolve(magWin != null ? magWin.pageShown + " shown at once, " + magWin.pageDropped + " taken back" : "not opened yet"));
    }

    @ReactMethod
    public void magSetPen(double mm, double color, boolean marker) {
        main.post(() -> {
            if (magWin != null) magWin.setPen((float) mm, PenIcon.argbOf((int) color), marker);
        });
    }

    private volatile boolean magGestures = false, magTwo = false, magThree = false;

    /** Which finger gestures MagWrite answers to (spread and pinch, with two or three fingers). */
    @ReactMethod
    public void magGestureConfig(boolean on, boolean two, boolean three) {
        main.post(() -> {
            magTwo = two;
            magThree = three;
            magGestures = on && (two || three);
            if (!on && magWin != null && magWin.isOpen()) closeMag("turned off");
            updateMonitor();
        });
    }

    /** MagWrite's height or zoom was changed in Settings while it's open. */
    @ReactMethod
    public void magConfigure(double height, double zoom) {
        main.post(() -> {
            if (magWin != null) magWin.configure((int) height, (float) zoom);
        });
    }

    /** Which eraser (0 spot, 1 stroke, 2 region) the box's Eraser, the stylus button and the pen's eraser end are. */
    @ReactMethod
    public void magSetErasers(double mainOne, double button, double end) {
        main.post(() -> {
            if (magWin != null) magWin.setErasers((int) mainOne, (int) button, (int) end);
        });
    }

    /** What the pen's tip does on the page: 0 writes, 10 / 11 / 12 erases (spot, stroke, region), -1 neither. */
    @ReactMethod
    public void magSetPageTool(double tool) {
        main.post(() -> {
            if (magWin != null) magWin.setPageTool((int) tool);
        });
    }

    /** A picture of the whole page for the box; strokes numbered up to upTo are in it, and what was written on the page before asOf. */
    @ReactMethod
    public void magSetPage(String path, double upTo, double asOf) {
        main.post(() -> {
            if (magWin != null && magWin.isOpen()) magWin.setPage(path, (int) upTo, (long) asOf);
        });
    }

    /** Another page shows now: drop the old picture and strokes up to upTo. */
    @ReactMethod
    public void magNewPage(double upTo) {
        main.post(() -> {
            if (magWin != null && magWin.isOpen()) magWin.newPage((int) upTo);
        });
    }

    @ReactMethod
    public void magMessage(String m) {
        main.post(() -> {
            if (magWin != null && magWin.isOpen()) magWin.setMessage(m);
        });
    }

    /** Strokes just erased: [[width, x, y, x, y, …], …] in screen pixels, painted out of the box. */
    @ReactMethod
    public void magErased(ReadableArray strokes) {
        java.util.List<float[]> list = new java.util.ArrayList<>();
        for (int i = 0; i < strokes.size(); i++) {
            ReadableArray a = strokes.getArray(i);
            if (a == null) continue;
            float[] f = new float[a.size()];
            for (int j = 0; j < f.length; j++) f[j] = (float) a.getDouble(j);
            list.add(f);
        }
        main.post(() -> {
            if (magWin != null && magWin.isOpen()) magWin.erased(list);
        });
    }

    private static float[] floats(ReadableArray a) {
        float[] f = new float[a == null ? 0 : a.size()];
        for (int j = 0; j < f.length; j++) f[j] = (float) a.getDouble(j);
        return f;
    }

    private static java.util.List<float[]> lists(ReadableArray a) {
        java.util.List<float[]> list = new java.util.ArrayList<>();
        for (int i = 0; a != null && i < a.size(); i++) if (a.getArray(i) != null) list.add(floats(a.getArray(i)));
        return list;
    }

    /** Whether the box's Undo and Redo have something to do. */
    @ReactMethod
    public void magSetSteps(boolean undo, boolean redo) {
        main.post(() -> {
            if (magWin != null) magWin.setSteps(undo, redo);
        });
    }

    /** Undo took these off the page: [[id, width, x, y, x, y, …], …] in screen pixels. */
    @ReactMethod
    public void magTakeBack(ReadableArray strokes) {
        java.util.List<float[]> list = lists(strokes);
        main.post(() -> {
            if (magWin != null && magWin.isOpen()) magWin.takeBack(list);
        });
    }

    /** Undo put these on the page again: [{id, width, color, marker, points, parts}, …] in screen pixels. */
    @ReactMethod
    public void magShow(ReadableArray strokes) {
        java.util.List<Runnable> show = new java.util.ArrayList<>();
        for (int i = 0; i < strokes.size(); i++) {
            com.facebook.react.bridge.ReadableMap m = strokes.getMap(i);
            if (m == null) continue;
            int id = (int) m.getDouble("id"), argb = PenIcon.argbOf((int) m.getDouble("color"));
            float width = (float) m.getDouble("width");
            boolean marker = m.getBoolean("marker");
            float[] pts = floats(m.getArray("points"));
            java.util.List<float[]> parts = lists(m.getArray("parts"));
            show.add(() -> magWin.show(id, pts, width, argb, marker, parts));
        }
        main.post(() -> {
            if (magWin != null && magWin.isOpen()) for (Runnable r : show) r.run();
        });
    }

    @ReactMethod
    public void magNotice(String m) {
        main.post(() -> {
            if (magWin != null && magWin.isOpen()) magWin.setNotice(m);
        });
    }

    /** The real shape of a line in the box: [[x, y, x, y, …], …] in screen pixels (id: the stroke's number; below 0: written on the page). */
    @ReactMethod
    public void magOutline(double id, ReadableArray parts) {
        java.util.List<float[]> list = new java.util.ArrayList<>();
        for (int i = 0; i < parts.size(); i++) {
            ReadableArray a = parts.getArray(i);
            if (a == null) continue;
            float[] f = new float[a.size()];
            for (int j = 0; j < f.length; j++) f[j] = (float) a.getDouble(j);
            list.add(f);
        }
        main.post(() -> {
            if (magWin != null && magWin.isOpen()) magWin.outline((int) id, list);
        });
    }

    private void closeMag(String why) {
        boolean was = magWin != null && magWin.isOpen();
        if (magWin != null) magWin.close();
        magRect = null;
        magFrameBlock = false;
        magLeaving = false;
        HostLog.trails = null;
        updateMonitor();
        lastAreas = null;
        if (areasInUse()) updateDisabledAreas();
        else areas.execute(HostPen::clearDisabledAreas);
        if (was) {
            WritableMap m = Arguments.createMap();
            m.putString("kind", "closed");
            m.putString("why", why == null ? "" : why);
            emit("magEvent", m);
        }
    }

    private final MagWriteWindow.Listener magListener = new MagWriteWindow.Listener() {
        private com.facebook.react.bridge.WritableArray arr(float[] v) {
            com.facebook.react.bridge.WritableArray a = Arguments.createArray();
            for (float f : v) a.pushDouble(f);
            return a;
        }

        @Override
        public void onStroke(float[] xyp, float thin) {
            WritableMap m = Arguments.createMap();
            m.putDouble("thin", thin);
            m.putString("kind", "stroke");
            m.putArray("points", arr(xyp));
            emit("magEvent", m);
        }

        @Override
        public void onEraser() {
            WritableMap m = Arguments.createMap();
            m.putString("kind", "eraser");
            emit("magEvent", m);
        }

        @Override
        public void onUndo(boolean redo) {
            WritableMap m = Arguments.createMap();
            m.putString("kind", redo ? "redo" : "undo");
            emit("magEvent", m);
        }

        @Override
        public void onRub(float[] xy, int mode) {
            WritableMap m = Arguments.createMap();
            m.putInt("mode", mode);
            m.putString("kind", "rub");
            m.putArray("points", arr(xy));
            m.putDouble("at", System.currentTimeMillis());
            emit("magEvent", m);
        }

        @Override
        public void onLasso() {
            WritableMap m = Arguments.createMap();
            m.putString("kind", "lasso");
            emit("magEvent", m);
        }

        @Override
        public void onErase(float[] xy, int mode) {
            WritableMap m = Arguments.createMap();
            m.putInt("mode", mode);
            m.putString("kind", "erase");
            m.putArray("points", arr(xy));
            emit("magEvent", m);
        }

        @Override
        public void onCloseTapped() {
            closeMag("closed");
        }

        @Override
        public void onPrefs(float zoom, boolean realPen, int height) {
            WritableMap m = Arguments.createMap();
            m.putInt("size", height);
            m.putBoolean("realPen", realPen);
            m.putString("kind", "prefs");
            m.putDouble("zoom", zoom);
            emit("magEvent", m);
        }

        @Override
        public void onRect(Rect box) {
            magRect = new Rect(box);
            lastAreas = null;
            updateDisabledAreas();
        }

        @Override
        public void onFramePen(boolean on) {
            magFrameBlock = on;
            updateDisabledAreas();
        }

        @Override
        public void onPlaced() {
            WritableMap m = Arguments.createMap();
            m.putString("kind", "placed");
            emit("magEvent", m);
        }

        @Override
        public void onLeaving(boolean on) {
            if (magLeaving == on) return;
            magLeaving = on;
            updateDisabledAreas();
        }

        @Override
        public boolean inkBlocked() {
            return (toolbarAttached && penOnTabBlock) || (freeShown() && free.penOnQuick()) || penOnBubble || penDragInkBlock || previewShown || settingsInkBlock || pickerShown || magFrameBlock;
        }

        @Override
        public void onPageStroke(int id, float[] xy, long began) {
            WritableMap m = Arguments.createMap();
            m.putString("kind", "pageStroke");
            m.putInt("id", id);
            m.putDouble("began", began);
            m.putArray("points", arr(xy));
            emit("magEvent", m);
        }

        @Override
        public void onPageErase(float[] xy, int mode, long began) {
            WritableMap m = Arguments.createMap();
            m.putString("kind", "pageErase");
            m.putInt("mode", mode);
            m.putDouble("began", began);
            m.putArray("points", arr(xy));
            emit("magEvent", m);
        }

        @Override
        public void onPenNear(boolean near) {
            WritableMap m = Arguments.createMap();
            m.putString("kind", "pen");
            m.putBoolean("near", near);
            emit("magEvent", m);
        }
    };

    @ReactMethod
    public void captureStats(Promise p) {
        main.post(() -> p.resolve((capture != null ? capture.stats() : "Input monitor: off")
                + "\nSide bar: " + (sideBar != null ? sideBar.status : "off")
                + "\nStylus button: " + (penLog != null ? penLog.status() : "off")
                + "\nToolbar touch area: " + ToolbarView.touchRegionStatus));
    }

    private void updateMonitor() {
        boolean want = captureOn || quickTapWatch || magGestures || TestRecorder.isActive() || (magWin != null && magWin.isOpen());
        if (want && capture == null) {
            capture = new CaptureMonitor(ctx(), new CaptureMonitor.Listener() {
                @Override
                public void onGesture(String gesture, String words) {
                    // Two fingers on the Freeform buttons, moving one of them: not a gesture on the page.
                    FreeToolbar own = free;
                    if (own != null && gesture.startsWith("f") && own.handlingFingers()) return;
                    if (gesture.endsWith("Spread") || gesture.endsWith("Pinch")) {
                        if (settingsInkBlock) return; // fingers on Settings, not on the note
                        boolean two = gesture.startsWith("f2");
                        if (magGestures && noteInFront && (two ? magTwo : magThree)) {
                            WritableMap g = Arguments.createMap();
                            g.putString("gesture", gesture.endsWith("Spread") ? "open" : "close");
                            String[] xy = words.split(",");
                            g.putInt("x", xy.length == 2 ? Integer.parseInt(xy[0]) : -1);
                            g.putInt("y", xy.length == 2 ? Integer.parseInt(xy[1]) : -1);
                            emit("magGesture", g);
                        }
                        return;
                    }
                    if (!captureOn && !(quickTapWatch && "used".equals(gesture))) return;
                    WritableMap m = Arguments.createMap();
                    m.putString("gesture", gesture);
                    m.putString("words", words);
                    emit("ftCapture", m);
                }

                @Override
                public void onTaps(String gesture, String words, String taps) {
                    if (!captureOn) return;
                    WritableMap m = Arguments.createMap();
                    m.putString("gesture", gesture);
                    m.putString("words", words);
                    m.putString("taps", taps);
                    emit("ftCapture", m);
                }

                @Override
                public boolean noteInFront() {
                    return noteInFront;
                }

                @Override
                public void onPenTouch(android.view.MotionEvent ev, int action, int tool) {
                    MagWriteWindow w = magWin;
                    if (w != null) w.pagePen(ev, action, tool);
                }
            });
        }
        if (capture == null) return;
        capture.enabled = captureEnabled;
        if (want && !capture.isRunning()) capture.start();
        else if (!want && capture.isRunning()) capture.stop();
    }

    /** Raw lines from the screen-wide plugin listener (JS), for the recording. */
    @ReactMethod
    public void testRaw(com.facebook.react.bridge.ReadableArray lines) {
        for (int i = 0; i < lines.size(); i++) TestRecorder.add("SCREEN", lines.getString(i));
    }

    @ReactMethod
    public void testPadClear() {
        main.post(() -> {
            if (TestPadView.current != null) TestPadView.current.clear();
        });
    }

    @ReactMethod
    public void hoverStats(Promise p) {
        main.post(() -> {
            WritableMap m = Arguments.createMap();
            m.putInt("events", (toolbar != null ? toolbar.hoverEventCount() : 0) + (free != null ? free.hoverEventCount() : 0));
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
                        if (!note && magWin != null && magWin.isOpen()) closeMag("left NOTE");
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
        boolean one = freeJson.isEmpty();
        if (toolbarAttached && !(want && one)) detachToolbar();
        if (freeShown() && !(want && !one)) hideFree();
        if (want && one && !toolbarAttached) attachToolbar();
        else if (want && !one && !freeShown()) showFree();
        if (bubbleOn && noteInFront) showBubble();
        else hideBubble();
        WritableMap m = Arguments.createMap();
        m.putBoolean("visible", barShown() || bubbleShown());
        m.putString("pkg", frontPkg);
        m.putString("activity", frontActivity);
        emit("ftVisible", m);
    }

    /** The shape settings last applied, to notice a turn or a switch of the Automatic rules. */
    private int appliedFixed = -2;
    private boolean appliedAlt = false;
    private boolean appliedGap = false;
    private int appliedTurn = 0;

    private boolean freeShown() {
        return free != null && free.isUp();
    }

    /** The toolbar is on the screen, in one piece or as separate buttons. */
    private boolean barShown() {
        return toolbarAttached || freeShown();
    }

    private void configureFree() {
        FreeToolbar.Look l = new FreeToolbar.Look();
        l.size = sizeLevel;
        l.penType = penType;
        l.penColor = penColor;
        l.penLabel = penLabel;
        l.customs = customsJson;
        l.activeTool = activeTool;
        l.eraserRegion = eraserRegion;
        l.holdSettings = holdSettings;
        List<String> ids = new ArrayList<>(java.util.Arrays.asList(tools.split(",")));
        ids.remove("");
        if (showSettings) ids.add(ToolbarView.SETTINGS);
        try {
            org.json.JSONArray a = new org.json.JSONArray(customsJson);
            for (int i = 0; i < a.length(); i++) ids.add(a.getJSONObject(i).getString("id"));
        } catch (Exception e) {
            Log.w(TAG, "custom buttons: " + e);
        }
        free.configure(ids, freeJson, l);
        updateDisabledAreas();
    }

    private void showFree() {
        if (free == null) {
            free = new FreeToolbar(ctx(), wm(), new FreeToolbar.Listener() {
                @Override
                public void onTap(String button) {
                    WritableMap m = Arguments.createMap();
                    m.putString("button", button);
                    emit("ftTap", m);
                }

                @Override
                public void onHoldSettings() {
                    onTap("settingsHold");
                }

                @Override
                public void onQuickTap(int id, int taps, List<int[]> strokes) {
                    WritableMap m = Arguments.createMap();
                    m.putInt("id", id);
                    m.putInt("taps", taps);
                    m.putString("strokes", QuickPadView.json(strokes));
                    emit("ftQuickTap", m);
                }

                @Override
                public void onPen() {
                    updateDisabledAreas();
                }

                @Override
                public void onDragStart() {
                    closeMenu();
                    emit("ftMenuClosed", Arguments.createMap());
                }

                @Override
                public void onMoved(String key, int x, int y, int w, int h) {
                    WritableMap m = Arguments.createMap();
                    m.putString("button", key);
                    m.putInt("x", x);
                    m.putInt("y", y);
                    m.putInt("w", w);
                    m.putInt("h", h);
                    emit("ftFreeMoved", m);
                }
            });
        }
        configureFree();
        free.show();
        updateDisabledAreas();
    }

    private void hideFree() {
        closeMenu();
        free.hide();
        lastAreas = null;
        if (areasInUse()) updateDisabledAreas();
        else areas.execute(HostPen::clearDisabledAreas);
    }

    private void applyConfig() {
        if (freeJson.isEmpty() ? freeShown() : toolbarAttached) syncVisibility(); // the other kind of layout
        if (freeShown()) configureFree();
        if (toolbar == null) return;
        Rect before = toolbarAttached ? toolbarRect() : null;
        int oldShape = toolbar.shape();
        boolean shapeSettingsChanged = fixedShape != appliedFixed || autoAlt != appliedAlt || topGap != appliedGap || autoTurn != appliedTurn;
        appliedFixed = fixedShape;
        appliedAlt = autoAlt;
        appliedGap = topGap;
        appliedTurn = autoTurn;
        toolbar.setPenType(penType);
        toolbar.setPenColor(penColor);
        toolbar.setHoldForSettings(holdSettings);
        toolbar.setTabSettings(tabSettings);
        toolbar.setUserDesign(userDesignJson);
        toolbar.setTools(tools);
        toolbar.setCustoms(customsJson);
        if (fixedShape >= 0) toolbar.setTailUp(false);
        toolbar.setShape(shownShape());
        toolbar.configure(sizeLevel, showSettings, moveMode, penLabel);
        if (!toolbarAttached) return;
        applyTab(new Rect(toolbarParams.x, toolbarParams.y + toolbar.topFill(),
                toolbarParams.x + toolbar.viewWidth(), toolbarParams.y + toolbar.viewHeight()), false);
        boolean resized = before.width() != toolbar.viewWidth() || before.height() != toolbar.viewHeight();
        if (posX != UNSET && (shapeSettingsChanged || resized || oldShape != toolbar.shape())) {
            // Turned, switched rules or changed size: choose the shape again for where it sits,
            // keeping the side against an edge (or its center), and save the new spot.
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
                public void onQuickTap(int id, int taps, java.util.List<int[]> strokes) {
                    WritableMap m = Arguments.createMap();
                    m.putInt("id", id);
                    m.putInt("taps", taps);
                    m.putString("strokes", QuickPadView.json(strokes));
                    emit("ftQuickTap", m);
                }

                @Override
                public void onDragStart() {
                    closeMenu();
                    dragW = toolbar.viewWidth();
                    dragH = toolbar.viewHeight();
                    toolbarDragX = toolbarParams.x;
                    toolbarDragY = toolbarParams.y;
                    beginDrag();
                    // Dragged by the pen (from the tab): no ink anywhere until it's lifted.
                    penDragInkBlock = toolbar.penDragging();
                    if (penDragInkBlock) updateDisabledAreas();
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
                public void onPenOnTab(boolean on) {
                    penOnTabBlock = on;
                    updateDisabledAreas();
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
                    penDragInkBlock = false;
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
        toolbar.setTabSettings(tabSettings);
        toolbar.setUserDesign(userDesignJson);
        toolbar.setTools(tools);
        toolbar.setCustoms(customsJson);
        toolbar.setShape(shownShape());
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
        if (posX != UNSET && posY != UNSET) {
            applyTab(new Rect(posX, posY, posX + toolbar.viewWidth(), posY + toolbar.viewHeight()), false);
        } else {
            toolbar.setTab(pullTabAlways ? ToolbarView.TAB_SIDE : ToolbarView.TAB_OFF, false, -1, 0);
        }
        boolean fill = topGap && posY != UNSET && posY <= mm(TOP_GAP_MM) - toolbar.edgeInset() + 1;
        toolbar.setTopFill(fill ? mm(TOP_GAP_MM) : 0);
        if (fill) posY = -toolbar.edgeInset();
        toolbar.setTailUp(false); // the middle shape keeps its own direction (no flip between halves)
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
        toolbar.quickReset();
        try {
            wm().removeView(toolbar);
        } catch (Exception e) {
            Log.w(TAG, "remove toolbar: " + e);
        }
        toolbarAttached = false;
        penOverToolbar = false;
        lastAreas = new ArrayList<Rect>().toString(); // the clear below leaves no areas
        areas.execute(HostPen::clearDisabledAreas); // same lane as updates, so it always comes last
        if (areasInUse()) {
            lastAreas = null;
            updateDisabledAreas(); // what still needs blocking (Settings open, the box, a preview)
        }
    }

    // ------------------------------------------------------------------ shape near edges
    // Within EDGE_ZONE_MM of the left or right edge the toolbar becomes a column, of the top or
    // bottom edge a row, and of two edges at once a corner elbow; elsewhere it's the diamond. The
    // zones are judged by the box the finger is dragging (the size the toolbar had when the drag
    // started), so a shape change mid-drag can't flip back and forth. The new shape keeps the side
    // that is near an edge where it was (or its center, away from edges). With the magnet on, a
    // release in a zone moves it flush against the edge(s): its outline touches the screen edge.

    private static final float EDGE_ZONE_MM = 15f;
    /** "Space at the top": Supernote's pull-down menu opens on swipes that start at the very top. */
    private static final float TOP_GAP_MM = 4f;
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
        // With the top fill showing, judge by the toolbar itself, below the fill.
        int oldFill = toolbar.topFill();
        if (oldFill > 0) r = new Rect(r.left, r.top + oldFill, r.right, r.bottom);
        boolean left = r.left < zone, right = s[0] - r.right < zone;
        boolean top = r.top < zone, bottom = s[1] - r.bottom < zone;
        int next = autoShape(left, right, top, bottom, s[1] >= s[0]);
        if (fixedShape >= 0) {
            // A shape chosen in Settings keeps its family. With Auto rotate, near an edge or corner
            // it turns to fit it; in the middle it has the turn chosen in Settings.
            if (autoRotate && !(left || right || top || bottom)) {
                // In the middle: the turn for whichever edge or corner is closest.
                int dl = r.left, dr = s[0] - r.right, dt = r.top, db = s[1] - r.bottom;
                int dx = Math.min(dl, dr), dy = Math.min(dt, db);
                boolean corner = Math.abs(dx - dy) < zone * 2;
                boolean nl = dl <= dr, nt = dt <= db;
                boolean useX = corner || dx < dy, useY = corner || dy <= dx;
                next = rotatedFixed(useX && nl, useX && !nl, useY && nt, useY && !nt, s[1] >= s[0]);
            } else {
                next = autoRotate ? rotatedFixed(left, right, top, bottom, s[1] >= s[0]) : fixedShape;
            }
            if (autoRotate && shapeMode == 1 && !snap) next = toolbar.shape(); // "when released"
            rotatedShape = autoRotate ? next : -1;
        } else {
            if (shapeMode == 1 && !snap) next = toolbar.shape(); // "when released": not mid-drag
            shape = next;
        }
        // A compact shape's tail of extra buttons points toward the middle of the screen (set on
        // release only, so it doesn't flip while dragging).
        toolbar.setTailUp(false); // never flips between the upper and lower half
        // The pull tab: decided on release, so it stays under the finger that is dragging it.
        float keepCx = r.left + toolbar.buttonsCenterX(), keepCy = r.top - oldFill + toolbar.buttonsCenterY();
        if (snap) applyTab(r, true);
        // Top fill: "Space at the top" on, and the toolbar against the top (the magnet, or dropped
        // within the space).
        int in0 = toolbar.edgeInset(), gapY = mm(TOP_GAP_MM) - in0;
        if (snap) toolbar.setTopFill(topGap && top && (magnet || r.top <= gapY) ? mm(TOP_GAP_MM) : 0);
        toolbar.setShape(next);
        int fillNow = toolbar.topFill();
        int w = toolbar.viewWidth(), h = toolbar.viewHeight() - fillNow; // h: the toolbar below any fill
        // Away from the edges, keep the buttons' middle where it was (the tab may have moved sides).
        int x = left ? r.left : right ? r.right - w : snap ? Math.round(keepCx - toolbar.buttonsCenterX()) : r.centerX() - w / 2;
        int y = top ? r.top : bottom ? r.bottom - h : snap ? Math.round(keepCy - (toolbar.buttonsCenterY() - fillNow)) : r.centerY() - h / 2;
        if (snap && magnet) {
            int in = toolbar.edgeInset() - toolbar.edgeGap(); // the outline comes up to the edge, with a small gap
            if (left) x = -in;
            else if (right) x = s[0] - w + in;
            if (top) y = -in;
            else if (bottom) y = s[1] - h + in;
        }
        // With the fill, x/y so far place the toolbar itself; the window starts the fill higher.
        if (fillNow > 0) y = (snap ? Math.max(y, gapY) : y) - fillNow;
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
        return ToolbarView.shapeOf(autoAlt ? ToolbarView.FAM_WIDE : ToolbarView.FAM_DIAMOND, autoTurn);
    }

    /**
     * Auto rotate: the turn of the fixed shape's family that fits the zone. Along an edge, the turn
     * with the most buttons in a line against it (then the longest side along it). In a corner, the
     * turn with the most buttons against its two edges, favoring the screen's longer edge (so an L
     * or J has its long arm along it). In the middle: the turn chosen in Settings.
     */
    private int rotatedFixed(boolean left, boolean right, boolean top, boolean bottom, boolean portrait) {
        if (!(left || right || top || bottom)) return fixedShape;
        int fam = fixedShape / 4;
        if (fam == ToolbarView.FAM_USER) return fixedShape;
        int best = fixedShape;
        float bestScore = -1;
        for (int t = 0; t < 4; t++) {
            int cand = ToolbarView.shapeOf(fam, (fixedShape + t) & 3); // the Settings turn first (wins ties)
            android.graphics.PointF[] c = toolbar.centersFor(cand);
            if (c.length == 0) continue;
            float minX = Float.MAX_VALUE, maxX = -Float.MAX_VALUE, minY = Float.MAX_VALUE, maxY = -Float.MAX_VALUE;
            for (android.graphics.PointF p : c) {
                minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
                minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
            }
            // Half the smallest distance between two buttons: "in line" means within it.
            float step = Float.MAX_VALUE;
            for (int i = 0; i < c.length; i++)
                for (int j = i + 1; j < c.length; j++) step = Math.min(step, (float) Math.hypot(c[i].x - c[j].x, c[i].y - c[j].y));
            float tol = (step == Float.MAX_VALUE ? 1 : step) * 0.45f;
            int onL = 0, onR = 0, onT = 0, onB = 0;
            for (android.graphics.PointF p : c) {
                if (p.x - minX < tol) onL++;
                if (maxX - p.x < tol) onR++;
                if (p.y - minY < tol) onT++;
                if (maxY - p.y < tol) onB++;
            }
            int vert = left ? onL : right ? onR : 0; // against a side edge
            int horiz = top ? onT : bottom ? onB : 0; // against the top or bottom
            float score;
            if ((left || right) && (top || bottom)) {
                score = (vert + horiz) * 100 + (portrait ? vert : horiz) * 10;
            } else if (left || right) {
                score = vert * 1000 + (maxY - minY) / Math.max(1f, maxX - minX + maxY - minY) * 100;
            } else {
                score = horiz * 1000 + (maxX - minX) / Math.max(1f, maxX - minX + maxY - minY) * 100;
            }
            if (score > bestScore + 0.01f) {
                bestScore = score;
                best = cand;
            }
        }
        return best;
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
        // The window may hang over the screen edge by its clear border, less a small gap, so the
        // outline comes right up to the edge without any of it going past.
        int in = toolbar.edgeInset() - toolbar.edgeGap();
        x = Math.max(-in, Math.min(s[0] - w + in, x));
        int minY = toolbar.topFill() == 0 && topGap ? mm(TOP_GAP_MM) - toolbar.edgeInset() : -in;
        y = Math.max(minY, Math.min(s[1] - h + in, y));
        toolbarParams.x = x;
        toolbarParams.y = y;
        toolbar.setWindowPosition(x, y);
    }

    /**
     * Where the pull tab goes for a toolbar in box r (screen): at the top, under it (if either tab
     * setting is on); with "Pull tab" on, elsewhere toward the middle of the screen, or diagonally
     * in a bottom corner. fillIncluded: r starts below any top fill already.
     */
    private void applyTab(Rect r, boolean fillIncluded) {
        int[] s = screenSize();
        int zone = mm(EDGE_ZONE_MM), in = toolbar.edgeInset();
        boolean left = r.left + in < zone, right = s[0] - (r.right - in) < zone;
        boolean top = r.top + in < zone, bottom = s[1] - (r.bottom - in) < zone;
        if (top) {
            toolbar.setTab(dragTabOn || pullTabAlways ? ToolbarView.TAB_TOP : ToolbarView.TAB_OFF, true, 0, 1);
        } else if (!pullTabAlways) {
            toolbar.setTab(ToolbarView.TAB_OFF, false, 0, 1);
        } else {
            // The tab's place follows the shape (ToolbarView.tabSpot), away from the edges near it.
            toolbar.setTabEdges(left, top, right, bottom);
            float dx = (s[0] / 2f - r.centerX()) / s[0], dy = (s[1] / 2f - r.centerY()) / s[1];
            // Snap small differences, so the side doesn't flip on tiny moves.
            dx = Math.round(dx * 100) / 100f;
            dy = Math.round(dy * 100) / 100f;
            toolbar.setTab(ToolbarView.TAB_SIDE, false, dx == 0 ? 1 : dx, dy == 0 ? 1 : dy);
        }
    }

    /** A window at x is against the left or right edge (in a top corner, with atTop). */
    private boolean atSide(int x) {
        int zone = mm(EDGE_ZONE_MM), in = toolbar.edgeInset();
        return x + in < zone || screenSize()[0] - (x + toolbar.viewWidth() - in) < zone;
    }

    /** A window at y is at the top of the screen (its outline within the top edge zone). */
    private boolean atTop(int y) {
        return y + toolbar.edgeInset() < mm(EDGE_ZONE_MM);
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

    /** Something of ours is on the screen that blocks ink somewhere, or will when the pen comes to it. */
    private boolean areasInUse() {
        return barShown() || bubbleShown() || magRect != null || previewShown || settingsInkBlock || pickerShown;
    }

    /** Tell NOTE not to ink under the toolbar (and the open menu). */
    private void updateDisabledAreas() {
        if (!areasInUse()) return;
        final List<Rect> rects = new ArrayList<>();
        if (magRect != null) rects.add(new Rect(magRect)); // MagWrite's writing box, with the narrow strips around it
        if ((toolbarAttached && penOnTabBlock) || (freeShown() && free.penOnQuick()) || penOnBubble || penDragInkBlock || previewShown || settingsInkBlock || pickerShown || magFrameBlock || magLeaving) {
            int[] sz = screenSize();
            rects.add(new Rect(0, 0, sz[0], sz[1])); // pen dragging the toolbar, or a page preview showing
        }
        // Only a stroke that starts on the toolbar or a panel is stopped: each area turns on while
        // the pen hovers over it, so a line drawn from the page keeps inking underneath.
        // One square per button (NOTE takes rectangles only), plus the tab and the top bubble, so
        // the empty parts of the toolbar's window stay writable.
        if (toolbarAttached && penOverToolbar) {
            for (Rect r : toolbar.noInkRects()) {
                r.offset(toolbarParams.x, toolbarParams.y);
                rects.add(r);
            }
        }
        if (freeShown()) rects.addAll(free.noInkRects());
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
        if (menu != null && menuBeside() != null) {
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
        if (menuBeside() == null) return;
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
            public void onDrag(int phase, float dx, float dy) {
                if (menu == null) return;
                if (phase == 0) {
                    menuDragX = menuParams.x;
                    menuDragY = menuParams.y;
                    // No ink anywhere while the panel is dragged (the pen would draw under it).
                    penDragInkBlock = true;
                    updateDisabledAreas();
                    return;
                }
                int[] sz = screenSize();
                int w = menu.getWidth(), h = menu.getHeight();
                int x = Math.max(0, Math.min(sz[0] - w, menuDragX + Math.round(dx)));
                int y = Math.max(0, Math.min(sz[1] - h, menuDragY + Math.round(dy)));
                if (x == menuParams.x && y == menuParams.y && phase == 1) return;
                menuParams.x = x;
                menuParams.y = y;
                menuRect.set(x, y, x + w, y + h);
                try {
                    wm().updateViewLayout(menu, menuParams);
                } catch (Exception e) {
                    Log.w(TAG, "drag menu: " + e);
                }
                if (phase == 2) {
                    prefs().edit().putInt("penPanelX", x).putInt("penPanelY", y).apply();
                    // Let the pen lift before the page takes ink again.
                    new Handler(Looper.getMainLooper()).postDelayed(() -> {
                        penDragInkBlock = false;
                        updateDisabledAreas();
                    }, 250);
                    updateDisabledAreas();
                }
            }

            @Override
            public void onOutsideTouch(float x, float y) {
                // A touch on the toolbar is handled by its tap (JS decides); anything else closes.
                int sx = Math.round(x) + menuParams.x, sy = Math.round(y) + menuParams.y;
                if (toolbarAttached && toolbarRect().contains(sx, sy)) return;
                if (freeShown() && free.contains(sx, sy)) return;
                if (bubbleShown() && bubble.rect().contains(sx, sy)) return;
                if (menu != null && menu.keepOpen) return; // Keep open: only ✕ or the button closes it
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

    /** Panels and messages open beside the toolbar, or beside Quick Tap's own button when that's off. */
    private Rect menuBeside() {
        Rect f = freeShown() ? free.rect() : null;
        return toolbarAttached ? toolbarRect() : f != null ? f : bubbleShown() ? bubble.rect() : null;
    }

    /** Size the panel to its contents and put it beside the toolbar, fully on screen. */
    private void placeMenu() {
        menu.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED);
        int mw = menu.getMeasuredWidth(), mh = menu.getMeasuredHeight();
        int[] s = screenSize();
        float dp = ctx().getResources().getDisplayMetrics().density;
        int gap = Math.round(8 * dp);
        Rect t = menuBeside();
        int x, y;
        SharedPreferences pp = prefs();
        if (menu.hasGrip() && pp.contains("penPanelX")) {
            // The pen panel with Keep open: where it was dragged to last.
            x = Math.max(0, Math.min(s[0] - mw, pp.getInt("penPanelX", 0)));
            y = Math.max(0, Math.min(s[1] - mh, pp.getInt("penPanelY", 0)));
            menuParams.x = x;
            menuParams.y = y;
            menuRect.set(x, y, x + mw, y + mh);
            return;
        }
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
        main.post(() -> {
            if (capture != null) capture.stop();
            if (sideBar != null) sideBar.stop();
            if (penLog != null) penLog.stop();
        });
        if (hostLog != null) hostLog.stop();
        main.post(() -> {
            if (toolbarAttached) detachToolbar();
            if (freeShown()) hideFree();
            hideBubble();
            if (magWin != null) magWin.close();
        });
        super.invalidate();
    }
}
