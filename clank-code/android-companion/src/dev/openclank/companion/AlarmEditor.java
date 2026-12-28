package dev.openclank.companion;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.TimePickerDialog;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Toast;
import java.time.DayOfWeek;
import java.time.LocalTime;
import java.time.format.TextStyle;
import java.util.Locale;
import java.util.StringJoiner;
import org.json.JSONArray;
import org.json.JSONObject;

/** Local editor using the same revision checks as paired alarm changes. */
final class AlarmEditor {
    private final Activity activity;
    private final String[] days = new String[7];

    private AlarmEditor(Activity activity) {
        this.activity = activity;
        for (int i=0; i<7; i++)
            days[i] = DayOfWeek.of(i+1).getDisplayName(TextStyle.SHORT, Locale.getDefault());
    }

    static void open(Activity activity) {
        if (!PhoneAlarms.ready(activity)) { PhoneAlarms.request(activity); return; }
        new AlarmEditor(activity).list();
    }

    private void show(AlertDialog.Builder builder) {
        AlertDialog dialog = builder.create();
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.show();
    }

    private void list() {
        try {
            JSONArray rows = PhoneAlarms.perform(activity,"alarms.list",new JSONObject()).getJSONArray("alarms");
            String[] entries = new String[rows.length()+1];
            entries[0] = "Add alarm";
            for (int i=0; i<rows.length(); i++) {
                JSONObject row = rows.getJSONObject(i);
                JSONArray repeat = row.getJSONArray("days");
                StringJoiner names = new StringJoiner(" ");
                for (int j=0; j<repeat.length(); j++) names.add(days[repeat.getInt(j)-1]);
                entries[i+1] = row.getString("time") + " · " + row.getString("label") + "\n"
                    + (repeat.length()==0 ? "Once" : names.toString()) + (row.getBoolean("enabled") ? "" : " · Off");
            }
            show(new AlertDialog.Builder(activity).setTitle("Companion alarms").setItems(entries,(d,i) -> {
                if (i==0) { edit(null); return; }
                JSONObject row = rows.optJSONObject(i-1);
                boolean on = row.optBoolean("enabled");
                show(new AlertDialog.Builder(activity).setTitle(entries[i])
                    .setItems(new String[]{"Edit",on?"Disable":"Enable","Delete"},(dialog,n) -> {
                        if (n==0) edit(row);
                        else if (n==1) change(on?"disable":"enable",row);
                        else show(new AlertDialog.Builder(activity).setTitle("Delete this alarm?")
                            .setMessage(entries[i]).setNegativeButton("Cancel",null)
                            .setPositiveButton("Delete",(confirm,k) -> change("delete",row)));
                    }).setNegativeButton("Back",(dialog,n)->list()));
            }).setNegativeButton("Close",null));
        } catch (Exception error) { toast("Cannot load alarms. Check exact alarm and notification access."); }
    }

    private void edit(JSONObject row) {
        LocalTime initial = row==null ? LocalTime.now().plusMinutes(25) : LocalTime.parse(row.optString("time"));
        TimePickerDialog picker = new TimePickerDialog(activity,(view,h,m) -> {
            String time = String.format(Locale.ROOT,"%02d:%02d",h,m);
            EditText label = new EditText(activity);
            label.setSingleLine();
            label.setHint("Alarm name");
            label.setSaveEnabled(false);
            label.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(256)});
            boolean[] selected = new boolean[7];
            if (row!=null) {
                label.setText(row.optString("label"));
                JSONArray repeat = row.optJSONArray("days");
                for (int i=0; i<repeat.length(); i++) selected[repeat.optInt(i)-1]=true;
            }
            LinearLayout header = new LinearLayout(activity);
            header.setOrientation(LinearLayout.VERTICAL);
            int pad = Math.round(20*activity.getResources().getDisplayMetrics().density);
            header.setPadding(pad,pad,pad,0);
            header.addView(label);
            android.widget.TextView hint = new android.widget.TextView(activity);
            hint.setText(time+" · Repeat on selected days. Leave blank for once."
                +(row!=null && !row.optBoolean("enabled") ? " This alarm will stay off." : ""));
            header.addView(hint);
            show(new AlertDialog.Builder(activity).setCustomTitle(header)
                .setMultiChoiceItems(days,selected,(d,i,value)->selected[i]=value)
                .setNegativeButton("Cancel",null).setPositiveButton("Save",(d,i)->{
                    JSONArray repeat = new JSONArray();
                    for (int j=0; j<7; j++) if (selected[j]) repeat.put(j+1);
                    String name=label.getText().toString().trim();
                    try {
                        JSONObject params = row==null ? new JSONObject() : new JSONObject(row.toString());
                        params.put("time",time).put("label",name.isEmpty()?"Reminder":name).put("days",repeat);
                        change(row==null?"create":"update",params);
                    } catch (org.json.JSONException error) { toast("Cannot save this alarm."); }
                }));
        },initial.getHour(),initial.getMinute(),android.text.format.DateFormat.is24HourFormat(activity));
        picker.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        picker.show();
    }

    private void change(String operation, JSONObject params) {
        try {
            PhoneAlarms.perform(activity,"alarms."+operation,params);
            list();
        } catch (Exception error) { toast("Could not save. Reopen My alarms to check access and current times."); }
    }

    private void toast(String message) {
        Toast.makeText(activity,message,Toast.LENGTH_LONG).show();
    }
}
