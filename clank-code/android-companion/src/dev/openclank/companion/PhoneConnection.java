package dev.openclank.companion;

import android.app.*;
import android.content.*;
import android.os.*;
import java.util.*;
import java.util.concurrent.*;
import org.json.JSONObject;

/** A single signed transport shared by the visible activity and the opt-in notification. */
public final class PhoneConnection extends Service {
    private static final int ID = 4922;
    private static final String CHANNEL = "phone-connection";
    private static volatile PhoneConnection service;
    private static Link link;
    static final ScheduledExecutorService network = Executors.newSingleThreadScheduledExecutor();

    static final class Link {
        final Context app;
        final PhoneFolder folder;
        final DeviceClient client;
        final Set<String> allowed = ConcurrentHashMap.newKeySet();
        volatile DeviceClient.Handler interactive;
        volatile int generation;

        Link(Context context) {
            app = context.getApplicationContext();
            folder = new PhoneFolder(app);
            SharedPreferences settings = app.getSharedPreferences("actions",MODE_PRIVATE);
            client = new DeviceClient(app,settings.getStringSet("allowed", Collections.emptySet())
                .toArray(new String[0]), this::dispatch);
        }

        private JSONObject dispatch(String method, JSONObject params) throws Exception {
            DeviceClient.Handler ui = interactive;
            boolean unlocked = ui != null && !app.getSystemService(KeyguardManager.class).isKeyguardLocked();
            if (!allowed.contains(method) || (!unlocked && !running())) throw new SecurityException();
            if (method.startsWith("alarms.")) {
                JSONObject result = PhoneAlarms.perform(app,method,params);
                BuddyService.notifyStatus(app,"Alarms · " + method.substring(7));
                return result;
            }
            if (method.equals("phone.diagnostics")) return LinuxTools.diagnostic(params.getString("report"));
            if (method.startsWith("files.")) return folder.run(method,params);
            if (method.equals("phone.status")) {
                BatteryManager bm = app.getSystemService(BatteryManager.class);
                int pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
                return new JSONObject().put("battery",pct < 0 || pct > 100 ? -1 : pct)
                        .put("charging",bm.isCharging());
            }
            if (!unlocked) throw new SecurityException("Open Companion to use the phone screen");
            return ui.run(method,params);
        }

        void pause() {
            interactive = null;
            client.setAppearanceListener(null);
            int ticket = ++generation;
            client.setForeground(false);
            if (running()) {
                client.setForeground(true);
                network.execute(() -> listen(ticket,0));
            }
        }

        private void listen(int ticket,int failures) {
            if (generation != ticket || interactive != null || !running()) return;
            int delay = 0;
            try {
                client.poll();
                if (failures > 0) showStatus("Listening for approved phone actions");
            } catch (Exception error) {
                if (generation != ticket || !running()) return;
                if (error instanceof DeviceClient.HttpError http &&
                    Set.of(401,403,409,410,422).contains(http.status)) {
                    new Handler(Looper.getMainLooper()).post(() -> {
                        if (generation == ticket) stop(app);
                    });
                    return;
                }
                delay = Math.min(120, 4 << Math.min(5, failures));
                showStatus("Connection interrupted · retrying");
            }
            int next = delay == 0 ? 0 : failures + 1;
            if (generation == ticket) network.schedule(() -> listen(ticket,next),delay,TimeUnit.SECONDS);
        }
    }

    static Link get(Context context) {
        if (link == null) link = new Link(context);
        return link;
    }

    static boolean running() { return service != null; }

    static void stop(Context context) {
        service = null;
        if (link != null && link.interactive == null) {
            link.generation++;
            link.client.setForeground(false);
        }
        context.stopService(new Intent(context,PhoneConnection.class));
    }

    private Notification notice(String status) {
        PendingIntent open = PendingIntent.getActivity(this,ID,new Intent(this,MainActivity.class),PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this,ID,new Intent(this,PhoneConnection.class)
                .setAction("stop"),PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this,CHANNEL).setSmallIcon(getApplicationInfo().icon)
            .setContentTitle("Open Clank · Available while locked").setContentText(status)
            .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true)
            .addAction(new Notification.Action.Builder(null,"Stop",stop).build()).build();
    }

    private static void showStatus(String status) {
        PhoneConnection current = service;
        if (current != null) current.getSystemService(NotificationManager.class).notify(ID,current.notice(status));
    }

    @Override public int onStartCommand(Intent intent,int flags,int id) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL,"Phone connection",NotificationManager.IMPORTANCE_LOW));
        if (intent == null || "stop".equals(intent.getAction()) || link == null ||
                !link.client.confirmed() || !manager.areNotificationsEnabled() ||
                manager.getNotificationChannel(CHANNEL).getImportance() == NotificationManager.IMPORTANCE_NONE) {
            stop(this);
            return START_NOT_STICKY;
        }
        startForeground(ID, notice("Listening for approved phone actions"));
        service = this;
        if (link.interactive == null) link.pause();
        return START_NOT_STICKY;
    }

    @Override public void onDestroy() {
        if (service == this) {
            service = null;
            if (link.interactive == null) link.pause();
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Override public android.os.IBinder onBind(Intent intent) { return null; }
}
