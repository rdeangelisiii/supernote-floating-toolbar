package com.sntoolbar;

import android.graphics.Region;
import android.util.Log;
import android.view.View;
import android.view.ViewTreeObserver;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;

/**
 * Lets only part of a window catch the pen and fingers; elsewhere they pass through to the page. Uses
 * the hidden ViewTreeObserver insets listener through reflection; if that fails, the whole window
 * catches them.
 */
final class TouchRegion {
    private TouchRegion() {}

    /**
     * Call from onAttachedToWindow (each new window needs it again). region: in the view's pixels,
     * locked on itself while it's read or changed; a change counts from the next layout. Null, or why
     * it didn't work.
     */
    static String limit(View v, Region region) {
        try {
            Class<?> l = Class.forName("android.view.ViewTreeObserver$OnComputeInternalInsetsListener");
            Class<?> info = Class.forName("android.view.ViewTreeObserver$InternalInsetsInfo");
            final Method setInsets = info.getMethod("setTouchableInsets", int.class);
            final Field regionField = info.getField("touchableRegion");
            final int only = info.getField("TOUCHABLE_INSETS_REGION").getInt(null);
            Object proxy = Proxy.newProxyInstance(l.getClassLoader(), new Class<?>[]{l}, (obj, m, args) -> {
                if ("onComputeInternalInsets".equals(m.getName()) && args != null && args.length == 1) {
                    setInsets.invoke(args[0], only);
                    Region tr = (Region) regionField.get(args[0]);
                    synchronized (region) {
                        tr.set(region);
                    }
                    return null;
                }
                if ("equals".equals(m.getName())) return obj == args[0];
                if ("hashCode".equals(m.getName())) return System.identityHashCode(obj);
                if ("toString".equals(m.getName())) return "FTTouchRegion";
                return null;
            });
            ViewTreeObserver.class.getMethod("addOnComputeInternalInsetsListener", l).invoke(v.getViewTreeObserver(), proxy);
            return null;
        } catch (Throwable t) {
            Log.w("FloatingToolbar", "touch region: " + t);
            return t.getClass().getSimpleName();
        }
    }
}
