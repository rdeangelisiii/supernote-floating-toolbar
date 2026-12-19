package com.sntoolbar;

import android.graphics.Rect;
import android.os.IBinder;
import android.os.Parcel;
import android.util.Log;

import java.lang.reflect.Method;
import java.util.List;

/**
 * Talks to the Supernote system service that NOTE uses for handwriting.
 *
 * This is NOT part of the official plugin SDK. The service name, interface token and transaction
 * codes were found by the community (see Notipal, https://github.com/Laumss/sn-plugins). A firmware
 * update can change them, so every call reports failure instead of throwing.
 *
 *  - code 1: "disable areas", rectangles where the pen must not write (so a pen tap on the toolbar
 *            leaves no ink underneath).
 *  - code 2: set the pen NOTE uses (type, width, color). Lasso and eraser are pen types too.
 */
final class HostPen {
    private static final String TAG = "FloatingToolbar";

    private static final String[] SERVICE_NAMES = {"service_myservice", "service.myservice"};
    private static final String INTERFACE_TOKEN = "android.demo.IMyService";
    private static final int CODE_DISABLE_AREAS = 1;
    private static final int CODE_PEN_INFO = 2;

    /** App name NOTE listens on for pen changes. */
    static final String NOTE_APP = "superNoteNote";
    /** Owner name for our disable areas: "note_" targets NOTE, the rest identifies this plugin. */
    static final String AREA_OWNER = "note_floatingtoolbar";

    /** A rectangle this large tells the service to forget this owner's areas. */
    private static final int CLEAR_EXTENT = 18888;

    private static IBinder binder;

    private HostPen() {}

    private static synchronized IBinder service() {
        if (binder != null && binder.isBinderAlive()) return binder;
        binder = null;
        try {
            Class<?> sm = Class.forName("android.os.ServiceManager");
            Method get = sm.getMethod("getService", String.class);
            for (String name : SERVICE_NAMES) {
                Object b = get.invoke(null, name);
                if (b instanceof IBinder) {
                    binder = (IBinder) b;
                    return binder;
                }
            }
            Log.w(TAG, "pen service not found");
        } catch (Throwable t) {
            Log.w(TAG, "pen service lookup failed: " + t);
        }
        return null;
    }

    /** Switch NOTE's tool. Returns false if the service is missing or refused. */
    static boolean setPen(int type, int width, int color) {
        IBinder b = service();
        if (b == null) return false;
        Parcel data = Parcel.obtain();
        Parcel reply = Parcel.obtain();
        try {
            data.writeInterfaceToken(INTERFACE_TOKEN);
            data.writeString(NOTE_APP);
            data.writeInt(type);
            data.writeInt(width);
            data.writeInt(color);
            boolean ok = b.transact(CODE_PEN_INFO, data, reply, 0);
            Log.i(TAG, "setPen type=" + type + " width=" + width + " color=" + color + " ok=" + ok);
            return ok;
        } catch (Throwable t) {
            Log.w(TAG, "setPen failed: " + t);
            binder = null;
            return false;
        } finally {
            data.recycle();
            reply.recycle();
        }
    }

    /** Replace this plugin's no-ink areas with the given screen rectangles. */
    static boolean setDisabledAreas(List<Rect> rects) {
        if (rects.isEmpty()) return clearDisabledAreas();
        return sendAreas(rects);
    }

    /** Remove all of this plugin's no-ink areas. */
    static boolean clearDisabledAreas() {
        boolean a = sendAreas(java.util.Collections.singletonList(new Rect(0, 0, 1, 1)));
        boolean b = sendAreas(java.util.Collections.singletonList(new Rect(0, 0, CLEAR_EXTENT, CLEAR_EXTENT)));
        return a && b;
    }

    private static boolean sendAreas(List<Rect> rects) {
        IBinder b = service();
        if (b == null) return false;
        Parcel data = Parcel.obtain();
        Parcel reply = Parcel.obtain();
        try {
            data.writeInterfaceToken(INTERFACE_TOKEN);
            data.writeString(AREA_OWNER);
            data.writeInt(rects.size());
            for (Rect r : rects) {
                data.writeInt(r.left);
                data.writeInt(r.top);
                data.writeInt(r.width());
                data.writeInt(r.height());
                data.writeInt(0);
            }
            return b.transact(CODE_DISABLE_AREAS, data, reply, 0);
        } catch (Throwable t) {
            Log.w(TAG, "disable areas failed: " + t);
            binder = null;
            return false;
        } finally {
            data.recycle();
            reply.recycle();
        }
    }
}
