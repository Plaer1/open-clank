package dev.openclank.companion;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.graphics.*;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.*;
import android.util.Base64;
import android.view.WindowManager;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.lang.ref.WeakReference;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import org.json.JSONObject;

public final class ScreenShare extends Service {
    private static final int SHARE = 4901;
    private static final String CHANNEL = "projection";
    // Consume consent in this process only. Android must never redeliver or persist a grant.
    private static DeviceClient pending;
    private static WeakReference<Activity> caller = new WeakReference<>(null);
    private static ScreenShare active;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService uploads = Executors.newSingleThreadExecutor();
    private DeviceClient client;
    private String origin, binding;
    private boolean registered, busy;
    private volatile boolean stopped;
    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader reader;
    private long nextFrame;
    private final Runnable stalled = () -> fail("No screen updates. Reopen the app you want to share and start sharing again.");

    private static boolean allowed(Context c) {
        NotificationManager manager = c.getSystemService(NotificationManager.class);
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return manager.areNotificationsEnabled() && channel != null &&
                channel.getImportance() != NotificationManager.IMPORTANCE_NONE &&
                c.getSystemService(PowerManager.class).isInteractive() &&
                !c.getSystemService(KeyguardManager.class).isKeyguardLocked();
    }

    static void request(Activity activity) {
        if (caller.get() == activity || pending != null || active != null) {
            Toast.makeText(activity, "Stop the current capture first.", Toast.LENGTH_SHORT).show();
            return;
        }
        try {
            activity.getSystemService(NotificationManager.class).createNotificationChannel(
                    new NotificationChannel(CHANNEL, "Screen sharing", NotificationManager.IMPORTANCE_DEFAULT));
            if (!allowed(activity)) {
                Toast.makeText(activity, "Unlock your phone and enable screen sharing notifications.", Toast.LENGTH_LONG).show();
                return;
            }
            caller = new WeakReference<>(activity);
            activity.startActivityForResult(activity.getSystemService(MediaProjectionManager.class)
                    .createScreenCaptureIntent(), SHARE);
        } catch (RuntimeException unavailable) {
            caller.clear();
            Toast.makeText(activity, "Check that Android allows screen sharing on this device.", Toast.LENGTH_SHORT).show();
        }
    }

    static boolean result(Activity activity, int request, int result, Intent data, DeviceClient client) {
        if (request != SHARE) return false;
        if (caller.get() != activity) return true;
        caller.clear();
        if (result != Activity.RESULT_OK || data == null) return true;
        if (!client.confirmed() || !allowed(activity)) {
            Toast.makeText(activity, "Check pairing and screen sharing notifications, then try again.", Toast.LENGTH_LONG).show();
            return true;
        }
        pending = client;
        try {
            activity.startForegroundService(new Intent(activity, ScreenShare.class)
                    .putExtra("grant", data));
        } catch (RuntimeException unavailable) {
            pending = null;
            Toast.makeText(activity, "Open Companion in the foreground and start sharing again.", Toast.LENGTH_SHORT).show();
        }
        return true;
    }

    static void stop(Context context) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            new Handler(Looper.getMainLooper()).post(() -> stop(context));
            return;
        }
        caller.clear();
        pending = null;
        if (active != null) active.end();
        else context.stopService(new Intent(context, ScreenShare.class));
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    private final BroadcastReceiver lock = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent intent) { end(); }
    };
    private final MediaProjection.Callback callback = new MediaProjection.Callback() {
        @Override public void onStop() { end(); }
    };

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || "stop".equals(intent.getAction()) || pending == null || active != null) {
            end();
            return START_NOT_STICKY;
        }
        client = pending;
        pending = null;
        active = this;
        origin = client.origin();
        binding = client.binding();
        try {
            if (!ready()) throw new IOException();
            PendingIntent stop = PendingIntent.getService(this, SHARE,
                    new Intent(this, ScreenShare.class).setAction("stop"), PendingIntent.FLAG_IMMUTABLE);
            Notification.Builder notification = new Notification.Builder(this, CHANNEL)
                    .setSmallIcon(getApplicationInfo().icon).setOngoing(true)
                    .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
                    .setContentTitle("Sharing your screen")
                    .setContentText(origin + " · Tap to stop").setContentIntent(stop);
            notification.addAction(new Notification.Action.Builder(null, "Stop", stop).build());
            startForeground(SHARE, notification.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            registerReceiver(lock, new IntentFilter(Intent.ACTION_SCREEN_OFF));
            registered = true;
            Intent grant = intent.getParcelableExtra("grant");
            projection = getSystemService(MediaProjectionManager.class)
                    .getMediaProjection(Activity.RESULT_OK, grant);
            projection.registerCallback(callback, main);
            Rect bounds = getSystemService(WindowManager.class).getMaximumWindowMetrics().getBounds();
            float scale = Math.min(1f, 1280f / Math.max(bounds.width(), bounds.height()));
            int w = Math.round(bounds.width() * scale), h = Math.round(bounds.height() * scale);
            reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2);
            reader.setOnImageAvailableListener(this::frame, main);
            display = projection.createVirtualDisplay("Open Clank", w, h,
                    getResources().getDisplayMetrics().densityDpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                    reader.getSurface(), null, main);
            if (display == null) throw new IOException();
            main.postDelayed(stalled, 15000);
            main.postDelayed(this::end, 600000);
        } catch (Exception unavailable) {
            fail("Sharing could not start. Unlock your phone and approve screen sharing again.");
        }
        return START_NOT_STICKY;
    }

    private boolean ready() {
        return !stopped && allowed(this) && client.confirmed() && binding.equals(client.binding())
                && DeviceClient.validOrigin(origin) && origin.equals(client.origin());
    }

    private void frame(ImageReader source) {
        if (stopped || reader != source) return;
        try (Image image = source.acquireLatestImage()) {
            if (image == null || busy || SystemClock.elapsedRealtime() < nextFrame) return;
            if (!ready()) { end(); return; }
            Image.Plane plane = image.getPlanes()[0];
            int width = image.getWidth(), height = image.getHeight();
            Bitmap bitmap = Bitmap.createBitmap(plane.getRowStride() / plane.getPixelStride(),
                    height, Bitmap.Config.ARGB_8888);
            bitmap.copyPixelsFromBuffer(plane.getBuffer());
            Bitmap cropped = Bitmap.createBitmap(bitmap, 0, 0, width, height);
            if (bitmap != cropped) bitmap.recycle();
            main.removeCallbacks(stalled);
            busy = true;
            nextFrame = SystemClock.elapsedRealtime() + 1000;
            uploads.execute(() -> send(cropped));
        } catch (RuntimeException failure) {
            fail("Screen unreadable. Start sharing again and select a different app.");
        }
    }

    private static String encode(Bitmap bitmap) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        for (int quality : new int[]{82, 62, 42, 25}) {
            bytes.reset();
            if (bitmap.compress(Bitmap.CompressFormat.JPEG, quality, bytes) && bytes.size() <= 88 * 1024)
                return Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
        }
        throw new IOException("Image too large");
    }

    private void send(Bitmap bitmap) {
        try {
            String image;
            try {
                image = encode(bitmap);
            } catch (IOException oversized) {
                Bitmap smaller = Bitmap.createScaledBitmap(bitmap, bitmap.getWidth() / 2,
                        bitmap.getHeight() / 2, true);
                try { image = encode(smaller); }
                finally { smaller.recycle(); }
            }
            if (!ready()) { main.post(this::end); return; }
            JSONObject response = client.capture("frame", image);
            if (!response.optBoolean("ok", true)) throw new IOException();
            main.post(() -> {
                busy = false;
                if (!ready()) { end(); return; }
                main.postDelayed(stalled, 15000);
            });
        } catch (Exception unavailable) {
            String reason = unavailable instanceof DeviceClient.HttpError error
                    ? "Sharing refused (HTTP " + error.status + "). Reconnect in Companion and try again."
                    : "Sharing stopped. Check your connection and reconnect in Companion.";
            main.post(() -> fail(reason));
        } finally {
            bitmap.recycle();
        }
    }

    private void fail(String reason) {
        if (!stopped) Toast.makeText(this, reason, Toast.LENGTH_LONG).show();
        end();
    }

    private void releaseProjection() {
        if (projection != null) projection.unregisterCallback(callback);
        if (display != null) display.release();
        if (reader != null) reader.close();
        if (projection != null) projection.stop();
        projection = null;
        display = null;
        reader = null;
    }

    private void end() {
        if (stopped) return;
        stopped = true;
        main.removeCallbacksAndMessages(null);
        releaseProjection();
        if (registered) unregisterReceiver(lock);
        if (client != null) uploads.execute(() -> {
            try { if (binding.equals(client.binding())) client.capture("stop", ""); }
            catch (Exception ignored) { /* The host also expires stale frames. */ }
        });
        uploads.shutdown();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onDestroy() {
        end();
        if (active == this) active = null;
        super.onDestroy();
    }
}
