package dev.openclank.companion;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

/** Single audible alarm with a visible stop action and a five-minute cutoff. */
public final class AlarmPlayer extends Service {
    private static final String STOP = "dev.openclank.companion.STOP";
    private static volatile String ringing;
    static boolean active(String id) { return id != null && id.equals(ringing); }
    private final Handler timer = new Handler(Looper.getMainLooper());
    private MediaPlayer player;

    static void stop(Context c, String id) {
        if (id.equals(ringing)) c.stopService(new Intent(c, AlarmPlayer.class));
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String id = intent.getStringExtra("alarm");
        if (STOP.equals(intent.getAction())) {
            if (ringing == null) stopSelf(startId);
            else stop(this, id);
            return START_NOT_STICKY;
        }
        release();
        ringing = id;
        PhoneAlarms.ensureChannel(this);
        PendingIntent stop = PendingIntent.getService(this, 0, new Intent(this, AlarmPlayer.class)
                .setAction(STOP).setData(Uri.parse("alarm:" + id)).putExtra("alarm", id),
                PendingIntent.FLAG_IMMUTABLE);
        PendingIntent screen = PendingIntent.getActivity(this, 0, new Intent(this, AlarmScreen.class)
            .setData(Uri.parse("alarm:" + id)).putExtra("alarm",id), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = new Notification.Builder(this, PhoneAlarms.CHANNEL)
                .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                .setContentTitle("Companion alarm").setContentText(intent.getStringExtra("label"))
                .setCategory(Notification.CATEGORY_ALARM).setOngoing(true).setDeleteIntent(stop)
                .addAction(new Notification.Action.Builder(null, "Stop", stop).build())
            .setContentIntent(screen).setVisibility(Notification.VISIBILITY_PRIVATE);
        if (android.os.Build.VERSION.SDK_INT < 34 || getSystemService(android.app.NotificationManager.class).canUseFullScreenIntent())
            builder.setFullScreenIntent(screen,true);
        Notification alert = builder.build();
        startForeground(704, alert);
        timer.postDelayed(() -> stopSelf(startId), 5 * 60 * 1000L);
        try {
            player = new MediaPlayer();
            player.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
            player.setWakeMode(this, PowerManager.PARTIAL_WAKE_LOCK);
            player.setLooping(true);
            player.setDataSource(this, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM));
            player.setOnPreparedListener(MediaPlayer::start);
            player.setOnErrorListener((mp, what, extra) -> { stopSelf(startId); return true; });
            player.prepareAsync();
        } catch (Exception unavailable) {
            stopSelf(startId);
        }
        return START_NOT_STICKY;
    }

    private void release() {
        timer.removeCallbacksAndMessages(null);
        ringing = null;
        if (player != null) player.release();
        player = null;
    }

    @Override public void onDestroy() {
        release();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
