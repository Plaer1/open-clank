package dev.openclank.companion;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.os.OutcomeReceiver;
import android.provider.Settings;
import android.service.settings.preferences.*;
import android.widget.Toast;
import java.util.function.Consumer;

/** API 36+. Only connect to the system Settings provider. Never guess private keys. */
final class PreferencesPanel implements AutoCloseable {
    private final Activity activity;
    private SettingsPreferenceServiceClient client;
    private boolean closed;
    PreferencesPanel(Activity activity) { this.activity=activity; }
    void open() {
        var services=activity.getPackageManager().queryIntentServices(
            new Intent(SettingsPreferenceService.ACTION_PREFERENCE_SERVICE),PackageManager.MATCH_SYSTEM_ONLY);
        if (services.size()!=1) { fallback(); return; }
        client=new SettingsPreferenceServiceClient(activity,services.get(0).serviceInfo.packageName,
            activity.getMainExecutor(),receive(this::list));
    }
    private <T> OutcomeReceiver<T,Exception> receive(Consumer<T> action) {
        return new OutcomeReceiver<>() {
            public void onResult(T value) {
                if (closed || activity.isFinishing() || !BuddyCapture.unlocked(activity)) return;
                try { action.accept(value); } catch (RuntimeException e) { fallback(); }
            }
            public void onError(Exception e) { if (!closed && !activity.isFinishing()) fallback(); }
        };
    }
    private void list(SettingsPreferenceServiceClient service) {
        service.getAllPreferenceMetadata(new MetadataRequest.Builder().build(),activity.getMainExecutor(),receive(result->{
            var rows=result.getMetadataList().stream().filter(m->m.isEnabled() && m.isAvailable() && !m.isRestricted()
                && m.isWritable() && m.getWriteSensitivity()==SettingsPreferenceMetadata.NO_SENSITIVITY
                && m.getTitle()!=null && !m.getTitle().isBlank()).toArray(SettingsPreferenceMetadata[]::new);
            if (rows.length==0) { fallback(); return; }
            String[] titles=new String[rows.length];
            for (int i=0;i<rows.length;i++) titles[i]=rows[i].getTitle();
            new AlertDialog.Builder(activity).setTitle("System preferences").setItems(titles,(d,i)->read(rows[i]))
                .setNegativeButton("Close",null).show();
        }));
    }
    private void read(SettingsPreferenceMetadata row) {
        client.getPreferenceValue(new GetValueRequest.Builder(row.getScreenKey(),row.getKey()).build(),
            activity.getMainExecutor(),receive(result->{
                if (result.getResultCode()!=GetValueResult.RESULT_OK ||
                    result.getValue().getType()!=SettingsPreferenceValue.TYPE_BOOLEAN) { fallback(); return; }
                boolean next=!result.getValue().getBooleanValue();
                new AlertDialog.Builder(activity).setTitle(row.getTitle()).setMessage(row.getSummary())
                    .setNegativeButton("Cancel",null).setPositiveButton(next?"Turn on":"Turn off",(d,i)->{
                        if (closed || !BuddyCapture.unlocked(activity)) return;
                        var value=new SettingsPreferenceValue.Builder(SettingsPreferenceValue.TYPE_BOOLEAN).setBooleanValue(next).build();
                        try {
                            client.setPreferenceValue(new SetValueRequest.Builder(row.getScreenKey(),row.getKey(),value).build(),
                                activity.getMainExecutor(),receive(r->{
                                    if (r.getResultCode()!=SetValueResult.RESULT_OK) fallback();
                                    else Toast.makeText(activity,"Preference updated",Toast.LENGTH_SHORT).show();
                                }));
                        } catch (RuntimeException e) { fallback(); }
                    }).show();
            }));
    }
    private void fallback() {
        Toast.makeText(activity,"Direct preference access unavailable. Opening Android Settings.",Toast.LENGTH_LONG).show();
        activity.startActivity(new Intent(Settings.ACTION_SETTINGS));
    }
    public void close() {
        closed=true;
        if (client!=null) client.close();
    }
}
