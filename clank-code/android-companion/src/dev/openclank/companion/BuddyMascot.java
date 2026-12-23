package dev.openclank.companion;

import android.animation.ValueAnimator;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.os.SystemClock;
import android.view.View;
import android.view.animation.PathInterpolator;
import java.time.LocalDate;

final class BuddyMascot extends View {
    private final Brand brand;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path panel = new Path(), icon = new Path();
    private final Path cap = new Path(), fold = new Path(), trim = new Path();
    private final PathInterpolator ease = new PathInterpolator(.42f, 0, .58f, 1);
    private final long start = SystemClock.uptimeMillis();
    private final Path snowflake = new Path();
    private final float[][] wind = new float[8][4];
    private final int[] fall = new int[8];
    private final float[] size = new float[8];
    final View snowfall;
    private boolean winter;
    private long checkMonth;

    BuddyMascot(Brand brand) {
        super(brand.context);
        this.brand = brand;
        snowfall = new View(brand.context) {
            @Override protected void onDraw(Canvas canvas) {
                float dp = getResources().getDisplayMetrics().density;
                canvas.scale(dp, dp);
                snow(canvas, SystemClock.uptimeMillis() - start);
            }
        };
        snowfall.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        snowfall.setVisibility(INVISIBLE);
        setContentDescription("Open Clank Buddy. Tap for actions or drag to move.");
        panel.moveTo(22, .88f);
        panel.lineTo(42.68f, 36.96f);
        panel.lineTo(1.32f, 36.96f);
        panel.close();

        // static/icons/treehouse-achievements/kit/mascot.svg, 100 × 100
        icon.moveTo(50, 10);
        icon.lineTo(91, 82);
        icon.lineTo(9, 82);
        icon.close();
        icon.moveTo(25, 55);
        icon.quadTo(50, 23, 75, 55);
        icon.quadTo(50, 87, 25, 55);
        icon.close();

        // static/icons/buddy-santa-hat.svg, 44 × 28
        cap.moveTo(4, 20);
        cap.cubicTo(8, 12, 16, 1, 24, 2);
        cap.cubicTo(30, 2, 35, 9, 39, 17);
        cap.lineTo(33, 18);
        cap.lineTo(25, 9);
        cap.lineTo(27, 20);
        cap.close();
        fold.moveTo(25, 9);
        fold.lineTo(28, 20);
        fold.lineTo(21, 19);
        fold.close();
        trim.moveTo(3, 18);
        trim.quadTo(13, 14, 26, 16);
        trim.quadTo(30, 16, 30, 20);
        trim.quadTo(30, 24, 26, 24);
        trim.quadTo(15, 22, 6, 26);
        trim.quadTo(2, 27, 1, 23);
        trim.quadTo(0, 19, 3, 18);
        trim.close();
        trim.addCircle(38, 18, 4.7f, Path.Direction.CW);
        paint.setStrokeJoin(Paint.Join.ROUND);

        // Desktop snowflake SVG, centered on its rotation axis.
        Path axis = new Path();
        axis.moveTo(0, -7); axis.lineTo(0, 7);
        for (int sign : new int[]{-1, 1}) {
            axis.moveTo(-2.2f, sign * 5);
            axis.lineTo(0, sign * 3);
            axis.lineTo(2.2f, sign * 5);
        }
        android.graphics.Matrix rotation = new android.graphics.Matrix();
        for (int angle = 0; angle < 180; angle += 60) {
            rotation.setRotate(angle);
            snowflake.addPath(axis, rotation);
        }
        java.util.Random random = new java.util.Random();
        for (int i = 0; i < fall.length; i++) {
            fall[i] = 3000 + random.nextInt(2000);
            size[i] = 8 + random.nextFloat() * 3;
            for (int j = 0; j < 4; j++) wind[i][j] = random.nextFloat() * 16 - 8;
        }
    }

    private void snow(Canvas canvas, long elapsed) {
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setStrokeWidth(1.55f);
        paint.setColor(0xffe3f8ff);
        for (int i = 0; i < fall.length; i++) {
            long time = elapsed + i * 670;
            float t = time % fall[i] / (float)fall[i];
            float u = 1 - Math.abs(time % 11400 / 5700f - 1);
            float[] w = wind[i];
            float drift = u < .31f ? tween(u/.31f, w[0], w[1])
                : u < .72f ? tween((u-.31f)/.41f, w[1], w[2])
                : tween((u-.72f)/.28f, w[2], w[3]);
            float opacity = t < .16f ? .92f*t/.16f : t < .77f
                ? .92f - .08f*(t-.16f)/.61f : .84f*(1-t)/.23f;
            paint.setAlpha(Math.round(255 * opacity));
            canvas.save();
            float y = t < .42f ? 30*t/.42f : t < .77f
                ? 30 + 38*(t-.42f)/.35f : 68 + 16*(t-.77f)/.23f;
            canvas.translate(14 + i*10 + drift, 6 + y);
            canvas.rotate(42*t);
            canvas.scale(size[i]/16, size[i]/16);
            canvas.drawPath(snowflake, paint);
            canvas.restore();
        }
        paint.setStrokeCap(Paint.Cap.BUTT);
        paint.setAlpha(255);
    }

    private float tween(float fraction, float a, float b) {
        return a + (b - a) * ease.getInterpolation(fraction);
    }

    private float wave(float phase, float a, float b) {
        if (phase < .25f) return tween(phase * 4, 0, a);
        if (phase < .5f) return tween(phase * 4 - 1, a, 0);
        if (phase < .75f) return tween(phase * 4 - 2, 0, b);
        return tween(phase * 4 - 3, b, 0);
    }

    private float turn(float phase) {
        if (phase < .35f) return tween(phase / .35f, 0, 3);
        if (phase < .60f) return tween((phase - .35f) / .25f, 3, -1);
        if (phase < .85f) return tween((phase - .60f) / .25f, -1, -3);
        return tween((phase - .85f) / .15f, -3, 0);
    }

    private void drawPath(Canvas canvas, Path path, int fill, int stroke, float width) {
        if (fill != 0) {
            paint.setColor(fill);
            paint.setStyle(Paint.Style.FILL);
            canvas.drawPath(path, paint);
        }
        if (width > 0) {
            paint.setColor(stroke);
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeWidth(width);
            canvas.drawPath(path, paint);
        }
    }

    @Override protected void onDraw(Canvas canvas) {
        long now = SystemClock.uptimeMillis();
        if (now >= checkMonth) {
            winter = LocalDate.now().getMonthValue() == 12;
            checkMonth = now + 60000;
        }
        // Mirror interactive-buddy.css float/turn and independent insignia breath.
        boolean animate = ValueAnimator.areAnimatorsEnabled() && isShown();
        long elapsed = animate ? now - start : 0;
        float idle = elapsed % 4000 / 4000f, breath = elapsed % 3700 / 3700f;
        float dp = getResources().getDisplayMetrics().density;
        canvas.scale(dp, dp);
        if (winter && animate) {
            snowfall.setVisibility(VISIBLE);
            snowfall.postInvalidateOnAnimation();
        } else snowfall.setVisibility(INVISIBLE);
        canvas.translate(6, 8 + wave(idle, -3, 2));
        canvas.rotate(turn(idle), 22, 35.2f);
        drawPath(canvas, panel, brand.panel, 0, 0);
        canvas.translate(5, 5);
        canvas.scale(1 + wave(breath, .025f, -.018f), 1 + wave(breath, -.024f, .019f), 17, 18.7f);
        canvas.save();
        canvas.scale(.34f, .34f);
        int tone = brand.light ? 0xff2469d8 : winter ? 0xff8adfff : 0xffffd662;
        drawPath(canvas, icon, 0, tone, 6);
        paint.setStyle(Paint.Style.FILL);
        canvas.drawCircle(50, 55, 13, paint);
        // Desktop masks the entire SVG to one tone. Keep the single pupil
        // inside the 13-unit iris even at the extremes of both waves.
        float dx = wave(elapsed % 7300 / 7300f, 5, -6);
        float dy = wave(elapsed % 5100 / 5100f, -2, 2.5f);
        paint.setColor(brand.bg);
        canvas.drawCircle(50 + dx, 55 + dy, 4, paint);
        canvas.restore();
        if (winter) {
            canvas.translate(4, -9 + (25 - 39f * 28 / 44) / 2);
            canvas.scale(39f / 44, 39f / 44);
            drawPath(canvas, cap, 0xffed434d, 0xff702831, 1.4f);
            drawPath(canvas, fold, 0xffbe3240, 0, 0);
            paint.setStrokeJoin(Paint.Join.MITER);
            drawPath(canvas, trim, 0xfffff4dc, 0xff72535a, 1.3f);
            paint.setStrokeJoin(Paint.Join.ROUND);
        }
        if (animate) postInvalidateOnAnimation();
    }
}
