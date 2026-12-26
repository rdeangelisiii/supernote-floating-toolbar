package com.sntoolbar;

import androidx.annotation.NonNull;

import com.facebook.react.uimanager.SimpleViewManager;
import com.facebook.react.uimanager.ThemedReactContext;
import com.facebook.react.uimanager.annotations.ReactProp;

/** QuickPadView as a React Native view: <QuickPad mode name strokes /> (see src/native.ts). */
public class QuickPadManager extends SimpleViewManager<QuickPadView> {
    @NonNull
    @Override
    public String getName() {
        return "FTQuickPad";
    }

    @NonNull
    @Override
    protected QuickPadView createViewInstance(@NonNull ThemedReactContext context) {
        return new QuickPadView(context);
    }

    @ReactProp(name = "mode")
    public void setMode(QuickPadView v, String mode) {
        v.setMode(mode);
    }

    @ReactProp(name = "name")
    public void setName(QuickPadView v, String name) {
        v.setName(name);
    }

    @ReactProp(name = "strokes")
    public void setStrokes(QuickPadView v, String strokes) {
        v.setStrokes(strokes);
    }
}
