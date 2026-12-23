package dev.openclank.companion;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.ImageFormat;
import android.graphics.Paint;
import android.hardware.Camera;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.view.Gravity;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

import java.io.IOException;
import org.json.JSONObject;

@SuppressWarnings("deprecation")
public final class ScanActivity extends Activity implements SurfaceHolder.Callback {
    private final HandlerThread worker = new HandlerThread("QR scanner");
    private Handler handler;
    private SurfaceHolder surface;
    private boolean resumed;
    private boolean requesting;
    private Session current;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        worker.start();
        handler = new Handler(worker.getLooper());
        Brand brand = new Brand(this, new JSONObject());
        brand.window(this);
        boolean wide = getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
        int gap = Math.round(16 * getResources().getDisplayMetrics().density);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(wide ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        layout.setBackgroundColor(brand.bg);
        layout.setOnApplyWindowInsetsListener((view, insets) -> {
            android.graphics.Insets bars = insets.getInsets(android.view.WindowInsets.Type.systemBars()
                    | android.view.WindowInsets.Type.displayCutout());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });
        LinearLayout controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.VERTICAL);
        controls.setGravity(Gravity.CENTER);
        controls.setPadding(gap, gap, gap, gap);
        controls.addView(brand.header());
        TextView instruction = new TextView(this);
        instruction.setText("Center the pairing QR code inside the frame.");
        instruction.setGravity(Gravity.CENTER);
        instruction.setTypeface(brand.bold);
        instruction.setTextColor(brand.fg);
        instruction.setAccessibilityHeading(true);
        instruction.setPadding(0, gap, 0, wide ? gap : 0);
        instruction.setTextSize(18);
        controls.addView(instruction);
        ScrollView guide = new ScrollView(this);
        guide.setFillViewport(true);
        guide.addView(controls);
        layout.addView(guide, wide ? new LinearLayout.LayoutParams(0, -1, 2)
                : new LinearLayout.LayoutParams(-1, -2));
        FrameLayout cameraView = new FrameLayout(this);
        cameraView.setBackgroundColor(0xff000000);
        SurfaceView preview = new SurfaceView(this);
        preview.getHolder().addCallback(this);
        cameraView.addView(preview);
        cameraView.addView(new View(this) {
            final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

            @Override protected void onDraw(Canvas canvas) {
                float half = Math.min(getWidth(), getHeight()) * .39f;
                float arm = half * .28f;
                canvas.translate(getWidth() / 2f, getHeight() / 2f);
                canvas.save();
                canvas.clipOutRect(-half, -half, half, half);
                canvas.drawColor(0x88000000);
                canvas.restore();
                paint.setStrokeCap(Paint.Cap.ROUND);
                for (int i = 0; i < 4; i++) {
                    for (int layer = 0; layer < 2; layer++) {
                        paint.setColor(layer == 0 ? 0xffffffff : brand.accent);
                        paint.setStrokeWidth(gap * (layer == 0 ? .42f : .24f));
                        canvas.drawLine(-half, -half, -half + arm, -half, paint);
                        canvas.drawLine(-half, -half, -half, -half + arm, paint);
                    }
                    canvas.rotate(90);
                }
            }
        });
        cameraView.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        layout.addView(cameraView, wide ? new LinearLayout.LayoutParams(0, -1, 3)
                : new LinearLayout.LayoutParams(-1, 0, 1));
        Button cancel = new Button(this);
        brand.button(cancel, brand.panel);
        cancel.setText("Cancel");
        cancel.setOnClickListener(v -> finish());
        LinearLayout.LayoutParams button = new LinearLayout.LayoutParams(-1, -2);
        if (!wide) button.setMargins(gap, gap, gap, gap);
        (wide ? controls : layout).addView(cancel, button);
        setContentView(layout);
        requesting = state != null && state.getBoolean("requesting");
    }

    @Override public void onSaveInstanceState(Bundle state) {
        state.putBoolean("requesting", requesting);
        super.onSaveInstanceState(state);
    }

    private boolean allowed() {
        return checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        requesting = false;
        if (allowed()) start();
        else {
            Toast.makeText(this, "Camera permission is required to scan.", Toast.LENGTH_LONG).show();
            finish();
        }
    }

    @Override public void onResume() {
        super.onResume();
        resumed = true;
        if (!allowed() && !requesting && !isFinishing()) {
            requesting = true;
            requestPermissions(new String[]{Manifest.permission.CAMERA}, 1);
            return;
        }
        start();
    }

    @Override public void surfaceCreated(SurfaceHolder holder) {
        surface = holder;
        start();
    }

    @Override public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {}

    private void start() {
        if (!resumed || surface == null || current != null || !allowed() || isFinishing()) return;
        current = new Session(surface, getDisplay().getRotation() * 90);
        handler.post(current::open);
    }

    private void stop() {
        if (current != null) handler.post(current::close);
        current = null;
    }

    @Override public void surfaceDestroyed(SurfaceHolder holder) {
        surface = null;
        stop();
    }

    @Override public void onPause() {
        resumed = false;
        stop();
        super.onPause();
    }

    @Override public void onDestroy() {
        worker.quitSafely();
        super.onDestroy();
    }

    // Camera.open binds callbacks to the opening thread. Keep all camera access there.
    private final class Session implements Camera.PreviewCallback {
        final SurfaceHolder target;
        final int rotation;
        Camera camera;
        Camera.Size size;

        Session(SurfaceHolder target, int rotation) {
            this.target = target;
            this.rotation = rotation;
        }

        void open() {
            try {
                Camera.CameraInfo info = new Camera.CameraInfo();
                int id = 0;
                for (int i = 0; i < Camera.getNumberOfCameras(); i++) {
                    Camera.getCameraInfo(i, info);
                    if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) {
                        id = i;
                        break;
                    }
                }
                Camera.getCameraInfo(id, info);
                camera = Camera.open(id);
                camera.setErrorCallback((error, source) -> complete(null));
                camera.setDisplayOrientation(info.facing == Camera.CameraInfo.CAMERA_FACING_FRONT
                        ? (720 - info.orientation - rotation) % 360
                        : (360 + info.orientation - rotation) % 360);
                Camera.Parameters params = camera.getParameters();
                params.setPreviewFormat(ImageFormat.NV21);
                if (params.getSupportedFocusModes().contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE))
                    params.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
                camera.setParameters(params);
                size = camera.getParameters().getPreviewSize();
                camera.setPreviewDisplay(target);
                camera.startPreview();
                camera.setOneShotPreviewCallback(this);
            } catch (IOException | RuntimeException failure) {
                complete(null);
            }
        }

        @Override public void onPreviewFrame(byte[] frame, Camera source) {
            if (camera == null) return;
            try {
                String text = decode(frame, size.width, size.height);
                if (text == null) camera.setOneShotPreviewCallback(this);
                else complete(text);
            } catch (RuntimeException failure) {
                complete(null);
            }
        }

        void close() {
            if (camera != null) camera.release();
            camera = null;
        }

        void complete(String text) {
            close();
            runOnUiThread(() -> {
                if (current != this || isFinishing()) return;
                if (text != null) setResult(RESULT_OK, new Intent().putExtra("qr", text));
                else Toast.makeText(ScanActivity.this, "Camera unavailable. Try again.", Toast.LENGTH_LONG).show();
                finish();
            });
        }
    }

    static String decode(byte[] frame, int width, int height) {
        PlanarYUVLuminanceSource source = new PlanarYUVLuminanceSource(
                frame, width, height, 0, 0, width, height, false);
        try {
            return new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(source))).getText();
        } catch (ReaderException unreadable) {
            return null;
        }
    }
}
