package dev.openclank.companion;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;

/** Fits the screenshot without changing it. Selection coordinates are fractions of the image. */
final class RegionView extends View {
    private static final int LEFT = 1, TOP = 2, RIGHT = 4, BOTTOM = 8, MOVE = 16, DRAW = 32;
    private final Bitmap source;
    private final RectF image = new RectF(), selection = new RectF(), before = new RectF();
    private final RectF box = new RectF();
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final float dp, slop;
    private int drag;
    private float startX, startY;

    RegionView(Context context, Bitmap bitmap) {
        super(context);
        source = bitmap;
        dp = getResources().getDisplayMetrics().density;
        slop = ViewConfiguration.get(context).getScaledTouchSlop();
        setContentDescription("Drag to select an image region. Drag inside to move it or drag an edge to resize.");
        setBackgroundColor(0xff101419);
    }

    Bitmap crop() {
        if (selection.isEmpty() || drag != 0) return null;
        int width = source.getWidth(), height = source.getHeight();
        int left = Math.round(selection.left * width), top = Math.round(selection.top * height);
        int right = Math.round(selection.right * width), bottom = Math.round(selection.bottom * height);
        if (right <= left || bottom <= top) return null;
        Bitmap part = Bitmap.createBitmap(source, left, top, right - left, bottom - top);
        // Android may return the original immutable bitmap for an explicit full-frame selection.
        if (part == source) return source.copy(Bitmap.Config.ARGB_8888, false);
        return part;
    }

    @Override protected void onSizeChanged(int w, int h, int oldWidth, int oldHeight) {
        if (drag != 0) finish(true);
        float pad = 10 * dp;
        float scale = Math.min((w - 2 * pad) / source.getWidth(), (h - 2 * pad) / source.getHeight());
        if (scale <= 0) {
            image.setEmpty();
            return;
        }
        float dx = source.getWidth() * scale / 2, dy = source.getHeight() * scale / 2;
        image.set(w / 2f - dx, h / 2f - dy, w / 2f + dx, h / 2f + dy);
    }

    private void project() {
        box.set(image.left + selection.left * image.width(), image.top + selection.top * image.height(),
                image.left + selection.right * image.width(), image.top + selection.bottom * image.height());
    }

    @Override protected void onDraw(Canvas canvas) {
        if (image.isEmpty()) return;
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(0xffffffff);
        canvas.drawBitmap(source, null, image, paint);
        if (selection.isEmpty()) return;
        project();
        canvas.save();
        canvas.clipOutRect(box);
        paint.setColor(0xa0080c12);
        canvas.drawRect(image, paint);
        canvas.restore();

        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(4 * dp);
        paint.setColor(0xb0101419);
        canvas.drawRect(box, paint);
        paint.setStrokeWidth(2 * dp);
        paint.setColor(0xff62c7e8);
        canvas.drawRect(box, paint);
        paint.setStyle(Paint.Style.FILL);
        handle(canvas, box.left, box.top);
        handle(canvas, box.right, box.top);
        handle(canvas, box.left, box.bottom);
        handle(canvas, box.right, box.bottom);
        if (box.width() > 72 * dp) {
            handle(canvas, box.centerX(), box.top);
            handle(canvas, box.centerX(), box.bottom);
        }
        if (box.height() > 72 * dp) {
            handle(canvas, box.left, box.centerY());
            handle(canvas, box.right, box.centerY());
        }
    }

    private void handle(Canvas canvas, float x, float y) {
        paint.setColor(0xff101419);
        canvas.drawCircle(x, y, 7 * dp, paint);
        paint.setColor(0xfff6be48);
        canvas.drawCircle(x, y, 5 * dp, paint);
    }

    private int hit(float x, float y) {
        if (!selection.isEmpty()) {
            project();
            float reach = 22 * dp;
            if (x >= box.left - reach && x <= box.right + reach
                    && y >= box.top - reach && y <= box.bottom + reach) {
                // Preserve a central move target even when the selection is small.
                float hx = Math.min(reach, box.width() / 3), hy = Math.min(reach, box.height() / 3);
                int horizontal = x <= box.left + hx ? LEFT : x >= box.right - hx ? RIGHT : 0;
                int vertical = y <= box.top + hy ? TOP : y >= box.bottom - hy ? BOTTOM : 0;
                return (horizontal | vertical) == 0 ? MOVE : horizontal | vertical;
            }
        }
        return image.contains(x, y) ? DRAW : 0;
    }

    private static float clamp(float value, float min, float max) {
        return Math.max(min, Math.min(value, max));
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        float x = event.getX(), y = event.getY();
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
            if (image.isEmpty()) return false;
            drag = hit(x, y);
            if (drag == 0) return false;
            before.set(selection);
            startX = x;
            startY = y;
            getParent().requestDisallowInterceptTouchEvent(true);
            return true;
        }
        if (drag == 0) return false;
        if (action == MotionEvent.ACTION_CANCEL || event.getPointerCount() != 1) {
            finish(true);
            return true;
        }
        float dx = (x - startX) / image.width(), dy = (y - startY) / image.height();
        if (drag == DRAW) {
            float u = (startX - image.left) / image.width(), v = (startY - image.top) / image.height();
            selection.set(u, v, clamp(u + dx, 0, 1), clamp(v + dy, 0, 1));
            selection.sort();
        } else if (drag == MOVE) {
            selection.set(before);
            selection.offset(clamp(dx, -before.left, 1 - before.right),
                    clamp(dy, -before.top, 1 - before.bottom));
        } else {
            float minW = Math.min(before.width(), slop / image.width());
            float minH = Math.min(before.height(), slop / image.height());
            if ((drag & LEFT) != 0) selection.left = clamp(before.left + dx, 0, before.right - minW);
            if ((drag & TOP) != 0) selection.top = clamp(before.top + dy, 0, before.bottom - minH);
            if ((drag & RIGHT) != 0) selection.right = clamp(before.right + dx, before.left + minW, 1);
            if ((drag & BOTTOM) != 0) selection.bottom = clamp(before.bottom + dy, before.top + minH, 1);
        }
        if (action == MotionEvent.ACTION_UP) {
            if (drag == DRAW && (selection.width() * image.width() < slop
                    || selection.height() * image.height() < slop)) selection.setEmpty();
            finish(false);
        }
        invalidate();
        return true;
    }

    private void finish(boolean cancel) {
        if (cancel) selection.set(before);
        drag = 0;
        if (getParent() != null) getParent().requestDisallowInterceptTouchEvent(false);
        invalidate();
    }
}
