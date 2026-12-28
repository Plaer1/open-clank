package dev.openclank.companion;

import android.accessibilityservice.AccessibilityService;
import android.app.*;
import android.content.*;
import android.graphics.Bitmap;
import android.hardware.HardwareBuffer;
import android.os.*;
import android.provider.Settings;
import android.view.Display;
import android.view.accessibility.AccessibilityEvent;
import android.widget.Toast;
import java.util.UUID;

/** Local tap only. No event subscription, view access, gestures or network. */
public final class BuddyCapture extends AccessibilityService {
    private static BuddyCapture active;
    private static Bitmap pending;
    private static String key;
    private boolean busy;

    @Override protected void onServiceConnected() { active = this; }
    @Override public boolean onUnbind(Intent intent) {
        if (active == this) active = null;
        return super.onUnbind(intent);
    }
    @Override public void onAccessibilityEvent(AccessibilityEvent event) {}
    @Override public void onInterrupt() {}

    static boolean unlocked(Context c) {
        return c.getSystemService(PowerManager.class).isInteractive()
            && !c.getSystemService(KeyguardManager.class).isKeyguardLocked();
    }

    static boolean connected() { return active != null; }

    static Intent accessibility(Context context) {
        Toast.makeText(context,"Select Buddy screenshot and turn it on. Return to your content and tap Explain this again.",Toast.LENGTH_LONG).show();
        return new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
    }

    private static void openSettings(Context context) {
        try {
            context.startActivity(accessibility(context).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            Toast.makeText(context,"Open Settings → Accessibility → Buddy screenshot, or share a screenshot to Explain this.",Toast.LENGTH_LONG).show();
        }
    }

    static boolean requireAccess(Context context) {
        if (!unlocked(context)) return false;
        if (connected()) return true;
        openSettings(context);
        return false;
    }

    static void request(Context context) {
        if (requireAccess(context)) active.shoot();
    }

    static Intent review(Context context, Bitmap image) {
        pending = image;
        String nonce = key = UUID.randomUUID().toString();
        new Handler(context.getMainLooper()).postDelayed(() -> {
            Bitmap stale = take(nonce);
            if (stale != null) stale.recycle();
        }, 10000);
        return new Intent(context, ExplainActivity.class).putExtra("shot", nonce);
    }

    static Bitmap take(String token) {
        if (token == null || !token.equals(key)) return null;
        Bitmap result = pending;
        pending = null;
        key = null;
        return result;
    }

    private void failed() {
        busy = false;
        Toast.makeText(this,"Screenshot unavailable. Try sharing a screenshot to Explain this.",Toast.LENGTH_LONG).show();
    }

    private void shoot() {
        if (busy || pending != null) return;
        busy = true;
        try {
            takeScreenshot(Display.DEFAULT_DISPLAY, getMainExecutor(), new TakeScreenshotCallback() {
                public void onFailure(int error) {
                    if (error == ERROR_TAKE_SCREENSHOT_NO_ACCESSIBILITY_ACCESS) {
                        busy = false;
                        openSettings(BuddyCapture.this);
                    } else failed();
                }
                public void onSuccess(ScreenshotResult result) {
                    busy = false;
                    try (HardwareBuffer buffer = result.getHardwareBuffer()) {
                        if (active != BuddyCapture.this || !unlocked(BuddyCapture.this)) return;
                        Bitmap gpu = Bitmap.wrapHardwareBuffer(buffer, result.getColorSpace());
                        if (gpu == null) { failed(); return; }
                        try { pending = gpu.copy(Bitmap.Config.ARGB_8888, false); }
                        finally { gpu.recycle(); }
                        if (pending == null) { failed(); return; }
                        startActivity(review(BuddyCapture.this, pending).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                    } catch (RuntimeException e) { failed(); }
                }
            });
        } catch (SecurityException denied) {
            busy = false;
            openSettings(this);
        } catch (RuntimeException e) { failed(); }
    }
}
