package dev.openclank.companion;

import android.app.*;
import android.content.*;
import android.os.Bundle;
import android.service.notification.*;
import android.widget.*;

/** Read on demand while unlocked. No event log or remote notification feed. */
public final class Alerts extends NotificationListenerService {
    private static volatile Alerts connected;
    @Override public void onListenerConnected() { connected=this; }
    @Override public void onListenerDisconnected() { if (connected==this) connected=null; }
    @Override public void onDestroy() { onListenerDisconnected(); super.onDestroy(); }

    static void browse(Activity a) {
        Alerts listener=connected;
        if (listener==null) {
            a.startActivity(new Intent(android.provider.Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
            return;
        }
        if (!BuddyCapture.unlocked(a)) return;
        StatusBarNotification[] rows=listener.getActiveNotifications();
        if (rows==null || rows.length==0) {
            Toast.makeText(a,"No active notifications",Toast.LENGTH_SHORT).show();
            return;
        }
        String[] names=new String[rows.length];
        for (int i=0;i<rows.length;i++)
            names[i]=rows[i].getPackageName()+"\n"+rows[i].getNotification().extras.getCharSequence(Notification.EXTRA_TITLE,"");
        show(new AlertDialog.Builder(a).setTitle("Notifications · on this phone")
            .setItems(names,(d,i)->listener.details(a,rows[i])).setNegativeButton("Done",null));
    }
    private static void show(AlertDialog.Builder b) {
        AlertDialog dialog=b.create();
        dialog.getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
        dialog.show();
    }
    private void details(Activity a, StatusBarNotification row) {
        if (!BuddyCapture.unlocked(a)) return;
        Notification n=row.getNotification();
        AlertDialog.Builder b=new AlertDialog.Builder(a).setTitle(row.getPackageName())
            .setMessage(n.extras.getCharSequence(Notification.EXTRA_BIG_TEXT,n.extras.getCharSequence(Notification.EXTRA_TEXT,"")))
            .setNegativeButton("Close",null);
        if (row.isClearable()) {
            b.setNeutralButton("Dismiss",(d,i)->{ if (BuddyCapture.unlocked(a)) cancelNotification(row.getKey()); });
            b.setPositiveButton("Snooze 15 min",(d,i)->{ if (BuddyCapture.unlocked(a)) snoozeNotification(row.getKey(),900000); });
        }
        if (n.actions!=null) outer: for (Notification.Action action:n.actions) {
            if (action.getRemoteInputs()==null || action.actionIntent==null) continue;
            for (RemoteInput field:action.getRemoteInputs()) {
                if (!field.getAllowFreeFormInput()) continue;
                LinearLayout box=new LinearLayout(a);
                box.setOrientation(LinearLayout.VERTICAL);
                EditText reply=new EditText(a);
                reply.setHint("Reply to "+n.extras.getCharSequence(Notification.EXTRA_TITLE,row.getPackageName()));
                Button send=new Button(a);
                send.setText("Review reply");
                send.setOnClickListener(v->{
                    String words=reply.getText().toString().trim();
                    if (words.isEmpty() || !BuddyCapture.unlocked(a)) return;
                    show(new AlertDialog.Builder(a).setTitle(reply.getHint()).setMessage(words)
                        .setNegativeButton("Cancel",null).setPositiveButton("Send",(d,i)->{
                            if (!BuddyCapture.unlocked(a) || connected!=this) return;
                            StatusBarNotification[] current=getActiveNotifications(new String[]{row.getKey()});
                            if (current==null || current.length!=1 || current[0].getPostTime()!=row.getPostTime()) {
                                Toast.makeText(a,"Notification changed. Open it again.",Toast.LENGTH_LONG).show();
                                return;
                            }
                            Bundle data=new Bundle();
                            data.putCharSequence(field.getResultKey(),words);
                            Intent result=new Intent();
                            RemoteInput.addResultsToIntent(new RemoteInput[]{field},result,data);
                            try { action.actionIntent.send(a,0,result); reply.setText(""); send.setEnabled(false); }
                            catch (PendingIntent.CanceledException e) { Toast.makeText(a,"Reply expired.",Toast.LENGTH_SHORT).show(); }
                        }));
                });
                box.addView(reply); box.addView(send); b.setView(box);
                break outer;
            }
        }
        show(b);
    }
}
