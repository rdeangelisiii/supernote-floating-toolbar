package com.sntoolbar;

import androidx.annotation.NonNull;

import com.facebook.react.uimanager.SimpleViewManager;
import com.facebook.react.uimanager.ThemedReactContext;

/** The Test menu's pad as a React Native view: <TestPad style={...} /> (see src/native.ts). */
public class TestPadManager extends SimpleViewManager<TestPadView> {
    @NonNull
    @Override
    public String getName() {
        return "FTTestPad";
    }

    @NonNull
    @Override
    protected TestPadView createViewInstance(@NonNull ThemedReactContext context) {
        return new TestPadView(context);
    }
}
