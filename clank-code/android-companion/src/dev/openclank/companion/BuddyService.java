package dev.openclank.companion;

import android.app.*;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.*;
import android.hardware.display.DisplayManager;
import android.os.IBinder;
import android.provider.Settings;
import android.os.Handler;
import android.os.Looper;
import android.view.*;
import android.widget.*;

import static android.view.WindowManager.LayoutParams.*;

/** Only the Companion supplies status. No notification listener or background capture. */
public final class BuddyService extends Service {
    private static final String CHANNEL = "buddy";
    private static final String DISMISS = "dev.openclank.companion.DISMISS_BUDDY";
    private static final int ID = 4920;
    private static volatile BuddyService active;

    private WindowManager windows;
    private WindowManager.LayoutParams position;
    private BuddyMascot mascot;
    private WindowManager.LayoutParams snowPosition;
    private Brand brand;
    private View popup;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable collapse = this::hidePopup;
    private final Runnable clearStatus = () -> {
        if (active == this) getSystemService(NotificationManager.class).notify(ID, notification("Buddy is on"));
    };
    private float xFraction, yFraction;
    private float downX, downY;
    private int startX, startY;
    private boolean dragging, watching, reminded;
    private final android.content.BroadcastReceiver battery = new android.content.BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (intent.getIntExtra("plugged",0) == 0) { reminded = false; return; }
            int target = getSharedPreferences("buddy",MODE_PRIVATE).getInt("charge",0);
            int level = intent.getIntExtra("level",-1)*100 / Math.max(1,intent.getIntExtra("scale",100));
            if (target > 0 && level >= target && !reminded) {
                reminded = true;
                notifyStatus(context,"Charged · " + level + "%");
            }
        }
    };

    static boolean start(Activity activity) {
        if (!Settings.canDrawOverlays(activity)) return false;
        try {
            activity.startForegroundService(new Intent(activity, BuddyService.class));
            return true;
        } catch (IllegalStateException | SecurityException unavailable) {
            return false;
        }
    }

    private static boolean inVr;
    static void immersive(boolean enabled) {
        inVr = enabled;
        if (active == null) return;
        if (enabled) {
            active.hidePopup();
            active.mascot.snowfall.setVisibility(View.INVISIBLE);
        }
        active.mascot.setVisibility(enabled ? View.INVISIBLE : View.VISIBLE);
    }

    static boolean isRunning() { return active != null; }

    static void stop(Context context) {
        context.stopService(new Intent(context, BuddyService.class));
    }

    static void notifyStatus(Context context, String message) {
        BuddyService buddy = active;
        if (buddy == null || message == null || message.trim().isEmpty()) return;
        context.getMainExecutor().execute(() -> {
            if (active != buddy) return;
            buddy.main.removeCallbacks(buddy.clearStatus);
            buddy.main.postDelayed(buddy.clearStatus, 6000);
            if (buddy.mascot.isShown() && !buddy.dragging &&
                    (buddy.popup == null || buddy.popup instanceof TextView)) buddy.showStatus(message);
            buddy.getSystemService(NotificationManager.class).notify(ID, buddy.notification(message));
        });
    }

    private Intent open() {
        return new Intent(Intent.ACTION_MAIN)
                .setClassName(this, getPackageName() + ".MainActivity")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }

    private Notification notification(String message) {
        PendingIntent tap = PendingIntent.getActivity(this, ID, open(), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent close = PendingIntent.getService(this, ID,
                new Intent(this, BuddyService.class).setAction(DISMISS), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL).setSmallIcon(getApplicationInfo().icon)
                .setContentTitle("Open Clank Buddy").setContentText(message)
                .setVisibility(Notification.VISIBILITY_SECRET).setContentIntent(tap)
                .setOnlyAlertOnce(true).setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "Dismiss", close).build()).build();
    }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        if (intent == null || DISMISS.equals(intent.getAction()) || !Settings.canDrawOverlays(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (active == this) return START_NOT_STICKY;
        getSystemService(NotificationManager.class).createNotificationChannel(
                new NotificationChannel(CHANNEL, "Open Clank Buddy", NotificationManager.IMPORTANCE_LOW));
        try {
            startForeground(ID, notification("Buddy is on"));
            show();
            active = this;
            immersive(inVr);
            registerReceiver(battery,new android.content.IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            watching = true;
        } catch (WindowManager.BadTokenException | WindowManager.InvalidDisplayException | SecurityException denied) {
            Toast.makeText(this, "Allow Companion to display over other apps.", Toast.LENGTH_SHORT).show();
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    private void show() {
        Display display = getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY);
        Context overlay = createWindowContext(display, TYPE_APPLICATION_OVERLAY, null);
        windows = overlay.getSystemService(WindowManager.class);
        brand = new Brand(overlay, PhoneConnection.get(this).client.appearance());
        mascot = new BuddyMascot(brand);
        mascot.setOnTouchListener(this::drag);
        mascot.setOnClickListener(v -> {
            if (popup instanceof LinearLayout) hidePopup();
            else showMenu();
        });
        position = layout(brand.dp(56), brand.dp(56));
        var prefs = getSharedPreferences("buddy", MODE_PRIVATE);
        xFraction = prefs.getFloat("x", .95f);
        yFraction = prefs.getFloat("y", .84f);
        snowPosition = layout(brand.dp(100), brand.dp(96));
        snowPosition.flags |= FLAG_NOT_TOUCHABLE | FLAG_LAYOUT_NO_LIMITS;
        // Android 12+ also checks window opacity when passing touches to another app.
        snowPosition.alpha = Math.min(.78f, getSystemService(android.hardware.input.InputManager.class)
            .getMaximumObscuringOpacityForTouch());
        place(true);
        windows.addView(mascot.snowfall, snowPosition);
        windows.addView(mascot, position);
    }

    private WindowManager.LayoutParams layout(int width, int height) {
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(width, height,
                TYPE_APPLICATION_OVERLAY, FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.TOP | Gravity.LEFT;
        return params;
    }

    private void hidePopup() {
        main.removeCallbacks(collapse);
        if (popup != null) {
            windows.removeViewImmediate(popup);
            popup = null;
        }
    }

    private void showPopup(View content, int duration, boolean sensitive) {
        hidePopup();
        Rect bounds = available();
        int limit = View.MeasureSpec.makeMeasureSpec(bounds.width(), View.MeasureSpec.AT_MOST);
        content.measure(limit, View.MeasureSpec.UNSPECIFIED);
        int width = content.getMeasuredWidth(), height = content.getMeasuredHeight();
        WindowManager.LayoutParams params = layout(width, height);
        if (sensitive) params.flags |= FLAG_SECURE;
        params.x = Math.max(0, Math.min(bounds.width() - width, position.x + (position.width - width) / 2));
        params.y = position.y >= height ? position.y - height : position.y + position.height;
        try {
            windows.addView(content, params);
            popup = content;
            main.postDelayed(collapse, duration);
        } catch (WindowManager.BadTokenException | WindowManager.InvalidDisplayException | SecurityException denied) {
            stopSelf();
        }
    }

    private TextView label(String title, int color) {
        TextView view = new TextView(brand.context);
        view.setText(title);
        view.setTextColor(color);
        view.setTypeface(brand.bold);
        view.setTextSize(14);
        view.setGravity(Gravity.CENTER);
        view.setPadding(brand.dp(10),brand.dp(6),brand.dp(10),brand.dp(6));
        view.setMinHeight(brand.dp(48));
        return view;
    }

    private void showStatus(String message) {
        TextView status = label(message, Brand.SKY);
        status.setMaxWidth(brand.dp(240));
        status.setMaxLines(3);
        status.setBackground(brand.box(Brand.INK, Brand.SKY, 20));
        status.setOnClickListener(v -> hidePopup());
        showPopup(status, 4000, true);
    }

    static void newChat(Context context) {
        if (!BuddyCapture.unlocked(context)) return;
        DeviceClient client = PhoneConnection.get(context).client;
        String site = client.origin();
        if (!client.confirmed() || !DeviceClient.validOrigin(site)) {
            Toast.makeText(context, "Pair this phone in Companion first.", Toast.LENGTH_LONG).show();
            return;
        }
        // A new root navigation opens the empty composer using the browser's own login.
        Intent chat = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(site + "/"))
                .addCategory(Intent.CATEGORY_BROWSABLE)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(android.provider.Browser.EXTRA_CREATE_NEW_TAB, true);
        try { context.startActivity(chat); }
        catch (android.content.ActivityNotFoundException | SecurityException unavailable) {
            Toast.makeText(context, "Could not open your browser.", Toast.LENGTH_LONG).show();
        }
    }

    private void showMenu() {
        LinearLayout menu = new LinearLayout(brand.context);
        menu.setBackground(brand.box(Brand.INK, Brand.SKY, 26));
        int pad = brand.dp(4);
        menu.setPadding(pad, pad, pad, pad);
        menu.setOrientation(LinearLayout.VERTICAL);
        LinearLayout actions = new LinearLayout(brand.context);
        LinearLayout controls = new LinearLayout(brand.context);
        menu.addView(actions);
        menu.addView(controls);
        TextView chat = label("New chat", Brand.INK);
        chat.setBackground(brand.box(Brand.SKY, Brand.INK, 22));
        chat.setOnClickListener(v -> { hidePopup(); newChat(this); });
        actions.addView(chat);
        TextView explain = label("Explain this", Brand.INK);
        explain.setBackground(brand.box(Brand.GOLD, Brand.INK, 22));
        explain.setOnClickListener(v -> {
            hidePopup();
            if (!BuddyCapture.requireAccess(this)) return;
            mascot.snowfall.setVisibility(View.INVISIBLE);
            mascot.setVisibility(View.INVISIBLE);
            // Allow WindowManager to apply the hide before the screenshot request.
            main.postDelayed(() -> BuddyCapture.request(this), 100);
            main.postDelayed(() -> immersive(inVr), 1100);
        });
        actions.addView(explain);
        TextView launch = label("Open app", Brand.SKY);
        launch.setOnClickListener(v -> { hidePopup(); startActivity(open()); });
        controls.addView(launch);
        TextView close = label("Dismiss", Color.WHITE);
        close.setOnClickListener(v -> stopSelf());
        controls.addView(close);
        showPopup(menu, 6000, false);
    }

    private boolean drag(View handle, MotionEvent event) {
        int dx = Math.round(event.getRawX() - downX);
        int dy = Math.round(event.getRawY() - downY);
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                downX = event.getRawX();
                downY = event.getRawY();
                startX = position.x;
                startY = position.y;
                dragging = false;
                break;
            case MotionEvent.ACTION_MOVE:
                if (!dragging && Math.hypot(dx, dy) <= ViewConfiguration.get(handle.getContext()).getScaledTouchSlop())
                    break;
                if (!dragging) hidePopup();
                dragging = true;
                position.x = startX + dx;
                position.y = startY + dy;
                place(false);
                break;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
                if (!dragging && event.getActionMasked() == MotionEvent.ACTION_UP) handle.performClick();
                if (dragging) getSharedPreferences("buddy", MODE_PRIVATE).edit()
                        .putFloat("x", xFraction).putFloat("y", yFraction).apply();
                dragging = false;
                break;
        }
        return true;
    }

    private Rect available() {
        WindowMetrics metrics = windows.getCurrentWindowMetrics();
        Rect bounds = new Rect(metrics.getBounds());
        bounds.inset(metrics.getWindowInsets().getInsetsIgnoringVisibility(
                WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()));
        return bounds;
    }

    private void place(boolean restore) {
        Rect bounds = available();
        int width = Math.max(0, bounds.width() - position.width);
        int height = Math.max(0, bounds.height() - position.height);
        if (restore) {
            position.x = Math.round(xFraction * width);
            position.y = Math.round(yFraction * height);
        } else {
            position.x = Math.max(0, Math.min(width, position.x));
            position.y = Math.max(0, Math.min(height, position.y));
            xFraction = position.x / (float) Math.max(1, width);
            yFraction = position.y / (float) Math.max(1, height);
        }
        snowPosition.x = position.x - (snowPosition.width - position.width) / 2;
        snowPosition.y = position.y - brand.dp(25);
        if (mascot.snowfall.isAttachedToWindow()) windows.updateViewLayout(mascot.snowfall, snowPosition);
        if (mascot.isAttachedToWindow()) windows.updateViewLayout(mascot, position);
    }

    @Override public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        hidePopup();
        if (mascot != null) mascot.post(() -> place(true));
    }

    @Override public void onDestroy() {
        main.removeCallbacksAndMessages(null);
        hidePopup();
        if (watching) unregisterReceiver(battery);
        if (active == this) active = null;
        if (mascot != null && mascot.snowfall.getParent() != null) windows.removeViewImmediate(mascot.snowfall);
        if (mascot != null && mascot.getParent() != null) windows.removeViewImmediate(mascot);
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
