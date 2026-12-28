package dev.openclank.companion;

import android.app.Activity;
import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZonedDateTime;
import java.util.UUID;

/** Local alarm clock. The receiver is private and never accepts alarm details from the caller. */
public final class PhoneAlarms extends BroadcastReceiver {
    static final String CHANNEL = "companion-alarms";
    private static final String FIRE = "dev.openclank.companion.FIRE";
    private static final int FLAGS = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;

    static boolean ready(Context c) {
        NotificationManager notifications = c.getSystemService(NotificationManager.class);
        NotificationChannel channel = notifications.getNotificationChannel(CHANNEL);
        return notifications.areNotificationsEnabled()
                && (channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE)
                && c.getSystemService(AlarmManager.class).canScheduleExactAlarms();
    }

    static void ensureChannel(Context c) {
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Companion alarms",
                NotificationManager.IMPORTANCE_HIGH);
        channel.setSound(null, null); // AlarmPlayer owns the looping alarm audio.
        c.getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    static void openNotifications(Activity activity) {
        try {
            activity.startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, activity.getPackageName()));
        } catch (android.content.ActivityNotFoundException | SecurityException unavailable) {
            android.widget.Toast.makeText(activity, "Open Settings → Apps → Companion → Notifications.",
                android.widget.Toast.LENGTH_LONG).show();
        }
    }

    static void request(Activity a) {
        ensureChannel(a);
        NotificationManager notifications = a.getSystemService(NotificationManager.class);
        if (!notifications.areNotificationsEnabled()) {
            openNotifications(a);
        } else if (notifications.getNotificationChannel(CHANNEL).getImportance() == NotificationManager.IMPORTANCE_NONE) {
            a.startActivity(new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, a.getPackageName()).putExtra(Settings.EXTRA_CHANNEL_ID, CHANNEL));
        } else if (!ready(a)) {
            a.startActivity(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                    Uri.parse("package:" + a.getPackageName())));
        }
    }

    private static SharedPreferences store(Context c) {
        return c.getSharedPreferences("companion-alarms", Context.MODE_PRIVATE);
    }

    private static JSONObject load(Context c, String id) throws Exception {
        String saved = store(c).getString(id, null);
        if (saved == null) throw new SecurityException();
        return new JSONObject(saved);
    }

    private static JSONObject view(JSONObject row) throws Exception {
        row.remove("at");
        return row.put("scheduled", row.getBoolean("enabled"));
    }

    private static void fields(JSONObject row, JSONObject params) throws Exception {
        String label = params.getString("label");
        String time = params.getString("time");
        JSONArray days = params.getJSONArray("days");
        if (label.codePointCount(0, label.length()) > 256 || !time.matches("([01][0-9]|2[0-3]):[0-5][0-9]")
                || days.length() > 7) throw new SecurityException();
        int seen = 0;
        for (int i = 0; i < days.length(); i++) {
            int day = days.getInt(i);
            if (day < 1 || day > 7 || (seen & 1 << day) != 0) throw new SecurityException();
            seen |= 1 << day;
        }
        row.put("label", label).put("time", time).put("days", days);
    }

    static synchronized JSONObject perform(Context c, String method, JSONObject params) throws Exception {
        if (!ready(c)) throw new SecurityException();
        SharedPreferences prefs = store(c);
        if ("alarms.list".equals(method)) {
            JSONArray alarms = new JSONArray();
            for (String id : prefs.getAll().keySet()) alarms.put(view(load(c, id)));
            return new JSONObject().put("alarms", alarms);
        }
        JSONObject row;
        if ("alarms.create".equals(method)) {
            if (prefs.getAll().size() >= 256) throw new SecurityException();
            row = new JSONObject().put("alarm", UUID.randomUUID().toString())
                    .put("revision", 1).put("enabled", true);
            fields(row, params);
        } else {
            String id = params.getString("alarm");
            row = load(c, id);
            if ("alarms.get".equals(method)) return view(row);
            long revision = row.getLong("revision");
            if (revision != params.getLong("revision")) throw new SecurityException();
            switch (method) {
                case "alarms.delete":
                    if (!prefs.edit().remove(id).commit()) throw new IOException();
                    c.getSystemService(AlarmManager.class).cancel(operation(c, id));
                    AlarmPlayer.stop(c, id);
                    return new JSONObject().put("ok", true);
                case "alarms.update": fields(row, params); break;
                case "alarms.enable": row.put("enabled", true); break;
                case "alarms.disable": row.put("enabled", false); break;
                default: throw new UnsupportedOperationException();
            }
            row.put("revision", revision + 1);
        }
        // Keep every future list response inside the signed delivery result budget.
        int bytes = 256;
        for (var entry : prefs.getAll().entrySet()) {
            if (!entry.getKey().equals(row.getString("alarm")))
                bytes += entry.getValue().toString().getBytes(java.nio.charset.StandardCharsets.UTF_8).length + 20;
        }
        if (bytes + row.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 65536)
            throw new SecurityException();
        save(c, row);
        AlarmPlayer.stop(c, row.getString("alarm"));
        return view(row);
    }

    // Empty mask means the next occurrence. Skip DST gaps and choose the earlier offset on overlap.
    static long next(ZonedDateTime now, LocalTime time, int mask) {
        for (LocalDate day = now.toLocalDate(); ; day = day.plusDays(1)) {
            if (mask != 0 && (mask & 1 << day.getDayOfWeek().getValue()) == 0) continue;
            ZonedDateTime candidate = day.atTime(time).atZone(now.getZone());
            if (candidate.toLocalDate().equals(day) && candidate.toLocalTime().equals(time)
                    && candidate.isAfter(now)) return candidate.toInstant().toEpochMilli();
        }
    }

    private static PendingIntent operation(Context c, String id) {
        Intent intent = new Intent(c, PhoneAlarms.class).setAction(FIRE)
                .setData(Uri.parse("alarm:" + id));
        return PendingIntent.getBroadcast(c, 0, intent, FLAGS);
    }

    private static void save(Context c, JSONObject row) throws Exception {
        String id = row.getString("alarm");
        AlarmManager manager = c.getSystemService(AlarmManager.class);
        PendingIntent op = operation(c, id);
        if (row.getBoolean("enabled")) {
            JSONArray days = row.getJSONArray("days");
            int mask = 0;
            for (int i = 0; i < days.length(); i++) mask |= 1 << days.getInt(i);
            long at = next(ZonedDateTime.now(), LocalTime.parse(row.getString("time")), mask);
            row.put("at", at);
            PendingIntent show = PendingIntent.getActivity(c, 0,
                    c.getPackageManager().getLaunchIntentForPackage(c.getPackageName()), FLAGS);
            manager.setAlarmClock(new AlarmManager.AlarmClockInfo(at, show), op);
        } else {
            manager.cancel(op);
            row.remove("at");
        }
        if (!store(c).edit().putString(id, row.toString()).commit()) throw new IOException();
    }

    static synchronized void restore(Context c) {
        if (!ready(c)) return;
        for (String id : store(c).getAll().keySet()) {
            try {
                JSONObject row = load(c, id);
                if (row.getBoolean("enabled")) save(c, row);
            } catch (Exception ignored) {
                // Keep restoring other alarms when an individual entry cannot be scheduled.
            }
        }
    }

    @Override public void onReceive(Context c, Intent intent) {
        if (!FIRE.equals(intent.getAction())) {
            PendingResult pending = goAsync();
            new Thread(() -> {
                try { restore(c); } finally { pending.finish(); }
            }, "restore-alarms").start();
            return;
        }
        synchronized (PhoneAlarms.class) {
            try {
                String id = intent.getData().getSchemeSpecificPart();
                JSONObject row = load(c, id);
                if (!row.getBoolean("enabled") || row.getLong("at") > System.currentTimeMillis()) return;
                if (row.getJSONArray("days").length() == 0) {
                    row.put("enabled", false).put("revision", row.getLong("revision") + 1);
                }
                save(c, row);
                if (ready(c)) c.startForegroundService(new Intent(c, AlarmPlayer.class)
                        .putExtra("alarm", id).putExtra("label", row.getString("label")));
            } catch (Exception ignored) {
                // A deleted alarm or a revoked Android grant can race a queued delivery.
            }
        }
    }
}
