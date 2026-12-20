package android.view;

/**
 * Compile-time stand-in for Android's hidden InputChannel (not in the public SDK). At run time the
 * system's own class is used: the framework loads first, so this copy is never loaded.
 */
public final class InputChannel {
    private InputChannel() {}
}
