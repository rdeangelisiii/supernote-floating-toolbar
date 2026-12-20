package android.view;

import android.os.Looper;

/**
 * Compile-time stand-in for Android's hidden InputEventReceiver (not in the public SDK), so
 * CaptureMonitor can receive the events of an input monitor. At run time the system's own class
 * is used: the framework loads first, so this copy is never loaded.
 */
public abstract class InputEventReceiver {
    public InputEventReceiver(InputChannel inputChannel, Looper looper) {
        throw new RuntimeException("stub");
    }

    public void onInputEvent(InputEvent event) {
    }

    public final void finishInputEvent(InputEvent event, boolean handled) {
        throw new RuntimeException("stub");
    }

    public void dispose() {
        throw new RuntimeException("stub");
    }
}
