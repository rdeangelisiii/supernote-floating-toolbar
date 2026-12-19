package com.sntoolbar;

import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;

/** NOTE-style pen nib icons, drawn in the pen's color. Shared by the toolbar and the favorites row. */
final class PenIcon {
    private PenIcon() {}

    /** Screen color for NOTE's raw pen color. */
    static int argbOf(int raw) {
        switch (raw) {
            case -101: return 0xFF5A5A5A; // dark gray
            case -102: return 0xFFAAAAAA; // light gray
            case 254: return 0xFFFFFFFF;  // white
            default: return 0xFF000000;
        }
    }

    private static Paint strokePaint(float dp) {
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setStyle(Paint.Style.STROKE);
        p.setColor(0xFF000000);
        p.setStrokeJoin(Paint.Join.ROUND);
        p.setStrokeCap(Paint.Cap.ROUND);
        p.setStrokeWidth(1.2f * dp);
        return p;
    }

    /** Draw the nib for pen type penType, centered at cx/y, s = icon size, rotated like NOTE's. */
    static void draw(Canvas canvas, float cx, float y, float s, int penType, int penColor, float dp) {
        Paint white = new Paint(Paint.ANTI_ALIAS_FLAG);
        white.setStyle(Paint.Style.FILL);
        white.setColor(0xFFFFFFFF);
        // The nib is drawn in the pen's color; light colors get a thin black edge so they show.
        Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG);
        ink.setStyle(Paint.Style.FILL);
        ink.setColor(argbOf(penColor));
        boolean edged = penColor == -102 || penColor == 254;
        Paint edge = strokePaint(dp);
        edge.setStrokeWidth(1.0f * dp);
        canvas.save();
        // +x now points up-right, along the pen.
        canvas.rotate(-45, cx, y);
        float half = s * 0.24f;
        Path nib = new Path();
        switch (penType) {
            case ToolbarView.PEN_INK: {
                nib.moveTo(cx + s * 0.44f, y - half);
                nib.lineTo(cx - s * 0.02f, y - half);
                nib.lineTo(cx - s * 0.26f, y - s * 0.07f);
                nib.lineTo(cx - s * 0.26f, y + s * 0.07f);
                nib.lineTo(cx - s * 0.02f, y + half);
                nib.lineTo(cx + s * 0.44f, y + half);
                nib.close();
                nib.addCircle(cx - s * 0.32f, y, s * 0.08f, Path.Direction.CW);
                canvas.drawPath(nib, ink);
                if (edged) canvas.drawPath(nib, edge);
                break;
            }
            case ToolbarView.PEN_MARKER: {
                // bell-shaped body narrowing to a chisel tip
                float hw = s * 0.30f;
                nib.moveTo(cx + s * 0.42f, y - hw);
                nib.quadTo(cx + s * 0.05f, y - hw, cx - s * 0.10f, y - s * 0.14f);
                nib.lineTo(cx - s * 0.24f, y - s * 0.12f);
                nib.lineTo(cx - s * 0.24f, y + s * 0.14f);
                nib.lineTo(cx - s * 0.10f, y + s * 0.16f);
                nib.quadTo(cx + s * 0.05f, y + hw, cx + s * 0.42f, y + hw);
                nib.close();
                canvas.drawPath(nib, ink);
                canvas.drawPath(nib, edge); // NOTE's marker icon is always outlined
                break;
            }
            case ToolbarView.PEN_CALLIGRAPHY: {
                // fountain-pen nib: tapered tip with a round breather hole and a slit
                nib.moveTo(cx + s * 0.44f, y - half);
                nib.lineTo(cx - s * 0.02f, y - half);
                nib.lineTo(cx - s * 0.32f, y);
                nib.lineTo(cx - s * 0.02f, y + half);
                nib.lineTo(cx + s * 0.44f, y + half);
                nib.close();
                canvas.drawPath(nib, ink);
                if (edged) canvas.drawPath(nib, edge);
                float hx = cx - s * 0.10f, hr = s * 0.075f;
                canvas.drawCircle(hx, y, hr, white);
                Paint hole = strokePaint(dp);
                hole.setStrokeWidth(1.2f * dp);
                canvas.drawCircle(hx, y, hr, hole);
                canvas.drawLine(hx - hr, y, cx - s * 0.30f, y, hole);
                break;
            }
            default: { // needle
                nib.moveTo(cx + s * 0.44f, y - half);
                nib.lineTo(cx - s * 0.02f, y - half);
                nib.lineTo(cx - s * 0.24f, y - s * 0.05f);
                nib.lineTo(cx - s * 0.30f, y);
                nib.lineTo(cx - s * 0.24f, y + s * 0.05f);
                nib.lineTo(cx - s * 0.02f, y + half);
                nib.lineTo(cx + s * 0.44f, y + half);
                nib.close();
                canvas.drawPath(nib, ink);
                if (edged) canvas.drawPath(nib, edge);
                // notch on the body, like NOTE's nib
                canvas.drawRect(cx + s * 0.20f, y - s * 0.03f, cx + s * 0.30f, y + s * 0.03f, white);
                Paint line = strokePaint(dp);
                line.setStrokeWidth(1.0f * dp);
                canvas.drawLine(cx - s * 0.30f, y, cx - s * 0.52f, y, line);
                break;
            }
        }
        canvas.restore();
    }
}
