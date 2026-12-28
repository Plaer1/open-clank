package dev.openclank.companion;

import android.app.*;
import android.app.admin.DevicePolicyManager;
import android.app.role.RoleManager;
import android.app.usage.UsageStatsManager;
import android.content.*;
import android.hardware.input.InputManager;
import android.media.*;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.net.*;
import android.os.*;
import android.provider.*;
import android.view.*;
import android.widget.*;
import java.util.*;

public final class PhoneTools extends Activity {
    private Brand brand;
    private PreferencesPanel preferences;
    @Override protected void onDestroy() {
        if (preferences!=null) preferences.close();
        ui.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
    private LinearLayout body;
    private ScrollView scroll;
    private Uri app;
    private static final int PHOTO=21, MEDIA=22, APK=23, TRASH=24;
    private Uri install;
    private int restore;
    private NotificationManager notices;
    private final Handler ui=new Handler(Looper.getMainLooper());

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        brand=new Brand(this,PhoneConnection.get(this).client.appearance());
        brand.window(this);
        app=Uri.parse("package:"+getPackageName());
        notices=getSystemService(NotificationManager.class);
        scroll=new ScrollView(this);
        scroll.setBackground(brand.background());
        body=new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        int pad=brand.dp(14);
        scroll.setOnApplyWindowInsetsListener((v,insets)->{
            android.graphics.Insets i=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout());
            scroll.setPadding(i.left,i.top,i.right,i.bottom);
            body.setPadding(pad,pad,pad,pad);
            return insets;
        });
        scroll.addView(body);
        setContentView(scroll);
        if (state!=null) restore=state.getInt("scroll");
    }
    @Override protected void onSaveInstanceState(Bundle out) {
        out.putInt("scroll",scroll.getScrollY());
        super.onSaveInstanceState(out);
    }
    @Override protected void onPause() { restore=scroll.getScrollY(); super.onPause(); }
    @Override protected void onResume() {
        super.onResume();
        render();
        scroll.post(()->scroll.scrollTo(0,restore));
    }
    private void heading(String label,int color) {
        TextView h=new TextView(this);
        h.setText(label);
        h.setTypeface(brand.bold); h.setTextColor(brand.light ? brand.fg : color);
        h.setPadding(0,brand.dp(12),0,brand.dp(8)); h.setTextSize(19);
        body.addView(h);
    }
    private void row(String label,Runnable run) { row(label,brand.panel,run); }
    private void row(String label,int color,Runnable run) {
        Button b=new Button(this);
        brand.button(b,color);
        b.setText(label); b.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);
        b.setFilterTouchesWhenObscured(true);
        b.setOnClickListener(v->{
            if (!BuddyCapture.unlocked(this)) return;
            try { run.run(); }
            catch (ActivityNotFoundException e) { toast("This device has no handler for that action."); }
            catch (SecurityException e) { toast("Android denied access. Check Special app access in Settings."); }
            catch (IllegalStateException | IllegalArgumentException e) { toast("That control is unavailable right now."); }
        });
        LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(-1,-2);
        params.bottomMargin=brand.dp(5);
        body.addView(b,params);
    }
    private void toast(String s) { Toast.makeText(this,s,Toast.LENGTH_LONG).show(); }
    // Android controls contributed independently by @quackadoodlegpt in PR #18.
    private void settingsRow(String label,String search,Runnable action) {
        row(label,()->{
            try { action.run(); }
            catch (ActivityNotFoundException | SecurityException unavailable) {
                toast("Open Android Settings and search for “"+search+"”.");
            }
        });
    }
    private void panel(String action) { startActivity(new Intent(action,app)); }
    private void open(String action) { startActivity(new Intent(action)); }
    private void launch(Class<?> type) { startActivity(new Intent(this,type)); }
    private void redraw() { restore=scroll.getScrollY(); render(); scroll.post(()->scroll.scrollTo(0,restore)); }

    private void render() {
        body.removeAllViews();
        heading("Assistant and device tools",Brand.GOLD);
        row("Ask Clank · type or speak",Brand.GOLD,()->launch(AssistantPanel.class));
        RoleManager roles=getSystemService(RoleManager.class);
        settingsRow(roles.isRoleHeld(RoleManager.ROLE_ASSISTANT) ? "Default assistant · Companion" : "Choose default assistant","Digital assistant app",()->{
            try { open(Settings.ACTION_VOICE_INPUT_SETTINGS); }
            catch (ActivityNotFoundException e) { startActivityForResult(roles.createRequestRoleIntent(RoleManager.ROLE_ASSISTANT),25); }
        });
        row("Read a screenshot · offline",Brand.SKY,()->pick(PHOTO,"image/*"));
        row("Try text selection",()->startActivity(new Intent(this,ExplainActivity.class).setAction("dev.openclank.companion.SAMPLE")));
        row(BuddyService.isRunning() ? "Hide floating Buddy" : "Show floating Buddy",()->{
            if (BuddyService.isRunning()) BuddyService.stop(this);
            else if (!notices.areNotificationsEnabled()) { PhoneAlarms.openNotifications(this); return; }
            else if (!Settings.canDrawOverlays(this)) { panel(Settings.ACTION_MANAGE_OVERLAY_PERMISSION); return; }
            else if (!BuddyService.start(this)) { toast("Could not start Buddy."); return; }
            ui.postDelayed(()->{ if (!isFinishing() && !isDestroyed()) redraw(); },500);
        });
        row("Floating stopwatch · picture-in-picture",()->launch(ToolPanel.class));
        row("Assistant volume",()->{
            if (Build.VERSION.SDK_INT>=37 && roles.isRoleHeld(RoleManager.ROLE_ASSISTANT)) {
                try {
                    getSystemService(AudioManager.class).adjustStreamVolume(AudioManager.STREAM_ASSISTANT,AudioManager.ADJUST_SAME,AudioManager.FLAG_SHOW_UI);
                    return;
                } catch (RuntimeException ignored) {}
            }
            open(Settings.ACTION_SOUND_SETTINGS);
        });
        row("NFC · make a launch tag",this::tag);
        heading("Focus and alarms",Brand.LIME);
        row(notices.isNotificationPolicyAccessGranted() ? "Manage Companion focus" : "Allow Companion focus mode",this::focus);
        row(notices.isNotificationListenerAccessGranted(new ComponentName(this,Alerts.class))
            ? "Notifications · read, reply or snooze" : "Choose notification access",()->Alerts.browse(this));
        row(notices.areNotificationsEnabled() ? "Companion notification settings" : "Allow Companion notifications",
            ()->PhoneAlarms.openNotifications(this));
        row(PhoneAlarms.ready(this) ? "My alarms" : "Set up exact alarms",()->AlarmEditor.open(this));
        if (Build.VERSION.SDK_INT>=34) row("Full-screen alarms · "+(notices.canUseFullScreenIntent()?"on":"off"),
            ()->panel(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT));
        SharedPreferences options=getSharedPreferences("tools",MODE_PRIVATE);
        boolean wake=options.getBoolean("wake",true);
        row("Wake screen for full-screen alarms · "+(wake?"on":"off"),()->{
            options.edit().putBoolean("wake",!wake).apply();
            redraw();
        });
        heading("Files and media",Brand.PINK);
        row(Environment.isExternalStorageManager()?"Browse shared storage":"Set up all files access",()->
            SharedFolderPicker.local(this,folder->{
                String[] names=folder.list();
                if (names==null) { toast("Cannot list this folder."); return; }
                Arrays.sort(names,String.CASE_INSENSITIVE_ORDER);
                new AlertDialog.Builder(this).setTitle(folder.getName()+" · "+names.length)
                    .setItems(names,null).setPositiveButton("Done",null).show();
            }));
        row("Review media for trash",()->new AlertDialog.Builder(this).setTitle("Choose local media")
            .setItems(new String[]{"Photo","Video"},(d,i)->{
                try { pick(MEDIA,i==0?"image/*":"video/*"); }
                catch (ActivityNotFoundException e) { toast("No media picker available."); }
            }).show());
        row(MediaStore.canManageMedia(this)?"Manage media · on":"Manage media access",this::mediaAccess);
        row("Review an APK for installation",()->pick(APK,"application/vnd.android.package-archive"));
        settingsRow("System volume","Volume",()->open(Settings.Panel.ACTION_VOLUME));
        row("Playback controls",this::players);
        row("Change media output",this::outputPicker);
        heading("Phone and connections",Brand.SKY);
        row("Display · brightness and sleep",this::display);
        if (Build.VERSION.SDK_INT>=36) row("System preferences",()->{
            if (preferences!=null) preferences.close();
            preferences=new PreferencesPanel(this);
            preferences.open();
        });
        row("App usage · last 24 hours",this::usage);
        ConnectivityManager net=getSystemService(ConnectivityManager.class);
        settingsRow("Internet","Internet",()->open(Settings.Panel.ACTION_INTERNET_CONNECTIVITY));
        settingsRow("Wi-Fi · available networks","Wi-Fi",()->open(Settings.Panel.ACTION_WIFI));
        row("Connection details",()->{
            android.net.Network current=net.getActiveNetwork();
            NetworkCapabilities caps=net.getNetworkCapabilities(current);
            if (caps==null) { toast("Offline"); return; }
            String kind=caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)?"Wi-Fi":
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)?"Cellular":"Other";
            new AlertDialog.Builder(this).setTitle(kind+(caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)?" · VPN":""))
                .setMessage((net.isActiveNetworkMetered()?"Metered":"Unmetered")+" · "+
                    (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)?"Internet available":"Internet unverified"))
                .setPositiveButton("Done",null).show();
        });

        int restriction=net.getRestrictBackgroundStatus();
        settingsRow("Mobile data · "+(restriction==ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED?"restricted":
            restriction==ConnectivityManager.RESTRICT_BACKGROUND_STATUS_WHITELISTED?"unrestricted":"Data Saver off"),"Data Saver",
            ()->panel(Settings.ACTION_IGNORE_BACKGROUND_DATA_RESTRICTIONS_SETTINGS));
        row("Keyboard, mouse and controllers",this::inputs);
        row("Test external input",()->launch(InputCheck.class));
        if (getPackageManager().hasSystemFeature("android.hardware.vr.high_performance"))
            row("Hide Buddy in VR",()->open(Settings.ACTION_VR_LISTENER_SETTINGS));
        row("Compose SMS · review in Messages",()->startActivity(new Intent(Intent.ACTION_SENDTO,Uri.parse("smsto:"))));
        DevicePolicyManager policy=getSystemService(DevicePolicyManager.class);
        ComponentName admin=new ComponentName(this,Admin.class);
        if (policy.isAdminActive(admin)) {
            row("Lock this phone now",()->new AlertDialog.Builder(this).setMessage("Lock the screen?")
                .setNegativeButton("Cancel",null).setPositiveButton("Lock",(d,i)->policy.lockNow()).show());
            row("Remove lock-screen admin",()->{policy.removeActiveAdmin(admin);toast("Lock permission removal requested.");});
        } else row("Enable one-tap screen lock",()->startActivity(new Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN)
            .putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN,admin)
            .putExtra(DevicePolicyManager.EXTRA_ADD_EXPLANATION,"Only used when you explicitly choose Lock on this phone.")));
        heading("Special app access",Brand.LIME);
        settingsRow("Alarms and reminders","Alarms and reminders",()->panel(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM));
        settingsRow("Display over other apps","Display over other apps",()->panel(Settings.ACTION_MANAGE_OVERLAY_PERMISSION));
        settingsRow("All files access","All files access",()->panel(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION));
        row("Back to Companion",brand.panel,this::finish);
    }

    private void pick(int code,String type) {
        Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type);
        if (code==MEDIA) intent=new Intent(Intent.ACTION_PICK, type.equals("video/*")
            ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI);
        startActivityForResult(intent,code);
    }
    @Override protected void onActivityResult(int code,int result,Intent data) {
        super.onActivityResult(code,result,data);
        if (!BuddyCapture.unlocked(this)) return;
        try {
            if (code==TRASH) {
                toast(result==RESULT_OK ? "Moved to trash." : "Media unchanged.");
                return;
            }
            if (code==26) {
                Uri uri=install; install=null;
                if (uri!=null && getPackageManager().canRequestPackageInstalls()) installer(uri);
                return;
            }
            if (result!=RESULT_OK || data==null || data.getData()==null) return;
            Uri uri=data.getData();
            if (!"content".equals(uri.getScheme())) return;
            if (code==PHOTO) startActivity(new Intent(this,ExplainActivity.class).setAction(Intent.ACTION_VIEW)
                .setDataAndType(uri,"image/*").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
            if (code==APK) {
                if (getPackageManager().canRequestPackageInstalls()) installer(uri);
                else { install=uri; startActivityForResult(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,app),26); }
            }
            if (code==MEDIA) {
                Uri target="media".equals(uri.getAuthority()) ? uri : MediaStore.getMediaUri(this,uri);
                if (target==null) { toast("Choose a photo stored on this device."); return; }
                new AlertDialog.Builder(this).setTitle("Move the selected item to trash?")
                    .setNegativeButton("Cancel",null).setPositiveButton("Trash",(d,i)->{
                        try { startIntentSenderForResult(MediaStore.createTrashRequest(getContentResolver(),List.of(target),true)
                            .getIntentSender(),TRASH,null,0,0,0); }
                        catch (Exception e) { toast("Android could not move this photo to trash."); }
                    }).show();
            }
        } catch (RuntimeException e) { toast("Could not open this file. Choose a local file and try again."); }
    }
    private void installer(Uri uri) {
        startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(uri,"application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
    }
    private boolean canRequestMediaManagement() {
        if (Environment.isExternalStorageManager() || MediaStore.canManageMedia(this)) return true;
        if (Build.VERSION.SDK_INT < 33) return checkSelfPermission("android.permission.READ_EXTERNAL_STORAGE")==0;
        return checkSelfPermission("android.permission.READ_MEDIA_IMAGES")==0 ||
            checkSelfPermission("android.permission.READ_MEDIA_VIDEO")==0;
    }
    private void mediaAccess() {
        if (canRequestMediaManagement()) panel(Settings.ACTION_REQUEST_MANAGE_MEDIA);
        else requestPermissions(Build.VERSION.SDK_INT>=33 ?
            new String[]{"android.permission.READ_MEDIA_IMAGES","android.permission.READ_MEDIA_VIDEO"} :
            new String[]{"android.permission.READ_EXTERNAL_STORAGE"},37);
    }
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] grants) {
        super.onRequestPermissionsResult(code,permissions,grants);
        if (code!=37 || isFinishing() || isDestroyed() || !BuddyCapture.unlocked(this) || grants.length==0) return;
        if (canRequestMediaManagement()) {
            try { panel(Settings.ACTION_REQUEST_MANAGE_MEDIA); }
            catch (ActivityNotFoundException | SecurityException e) { toast("Open Special app access → Media management apps."); }
            return;
        }
        new AlertDialog.Builder(this).setTitle("Media access is off")
            .setMessage("You can still choose individual images. To manage media, allow photos or videos under App permissions.")
            .setNegativeButton("Cancel",null).setPositiveButton("App settings",(dialog,which)->{
                try { panel(Settings.ACTION_APPLICATION_DETAILS_SETTINGS); }
                catch (ActivityNotFoundException | SecurityException e) { toast("Open Settings → Apps → Companion."); }
            }).show();
    }
    private void outputPicker() {
        // Cross-app MEDIA_ROUTING_CONTROL requires the companion-watch role.
        if (Build.VERSION.SDK_INT>=34) {
            try { if (MediaRouter2.getInstance(this).showSystemOutputSwitcher()) return; }
            catch (SecurityException | IllegalStateException unavailable) { /* use the system panel */ }
        }
        open(Settings.Panel.ACTION_VOLUME);
    }
    private void players() {
        if (!notices.isNotificationListenerAccessGranted(new ComponentName(this,Alerts.class))) {
            open(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS); return;
        }
        List<MediaController> sessions=getSystemService(MediaSessionManager.class).getActiveSessions(new ComponentName(this,Alerts.class));
        if (sessions.isEmpty()) { toast("No active media sessions."); return; }
        String[] apps=new String[sessions.size()];
        for(int i=0;i<apps.length;i++) apps[i]=sessions.get(i).getPackageName();
        new AlertDialog.Builder(this).setTitle("Choose player").setItems(apps,(d,i)->{
            MediaController.TransportControls t=sessions.get(i).getTransportControls();
            new AlertDialog.Builder(this).setTitle(apps[i]).setItems(new String[]{"Play","Pause","Next","Previous","System volume and output"},(dialog,n)->{
                try {
                    switch(n) {
                        case 0 -> t.play();
                        case 1 -> t.pause();
                        case 2 -> t.skipToNext();
                        case 3 -> t.skipToPrevious();
                        case 4 -> open(Settings.Panel.ACTION_VOLUME);
                    }
                } catch (RuntimeException e) { toast("Player unavailable. Reopen the player and try again."); }
            }).show();
        }).show();
    }
    private void focus() {
        if (!notices.isNotificationPolicyAccessGranted()) { open(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS); return; }
        // Modern Android scopes these requests to Companion's own mode.
        if (Build.VERSION.SDK_INT<35) { open(Settings.ACTION_SOUND_SETTINGS); return; }
        new AlertDialog.Builder(this).setTitle("Companion focus").setItems(
            new String[]{"Priority only","Alarms only","End Companion focus"},(d,i)->{
            try { notices.setInterruptionFilter(new int[]{2,4,1}[i]); }
            catch (SecurityException e) { toast("Check Modes access."); }
        }).show();
    }
    private void display() {
        if (!Settings.System.canWrite(this)) { panel(Settings.ACTION_MANAGE_WRITE_SETTINGS); return; }
        new AlertDialog.Builder(this).setTitle("Display").setItems(
            new String[]{"Brightness 25%","Brightness 60%","Brightness 100%","Adaptive brightness","Sleep after 1 min","Sleep after 5 min","Sleep after 10 min","More display settings"},(d,i)->{
            try {
                if (i==7) { open(Settings.ACTION_DISPLAY_SETTINGS); return; }
                boolean ok;
                if (i<4) {
                    ok=Settings.System.putInt(getContentResolver(),Settings.System.SCREEN_BRIGHTNESS_MODE,i==3?1:0);
                    if (ok && i<3) ok=Settings.System.putInt(getContentResolver(),Settings.System.SCREEN_BRIGHTNESS,new int[]{64,153,255}[i]);
                } else ok=Settings.System.putInt(getContentResolver(),Settings.System.SCREEN_OFF_TIMEOUT,new int[]{60000,300000,600000}[i-4]);
                if (!ok) toast("Android declined that display setting.");
            } catch (SecurityException e) { toast("Check Modify system settings."); }
        }).show();
    }
    private void usage() {
        if (getSystemService(AppOpsManager.class).unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS,
                android.os.Process.myUid(),getPackageName())!=AppOpsManager.MODE_ALLOWED) {
            panel(Settings.ACTION_USAGE_ACCESS_SETTINGS); return;
        }
        long now=System.currentTimeMillis();
        var stats=getSystemService(UsageStatsManager.class).queryAndAggregateUsageStats(now-86400000L,now);
        String[] rows=stats.values().stream().filter(s->s.getTotalTimeInForeground()>0)
            .sorted((a,b)->Long.compare(b.getTotalTimeInForeground(),a.getTotalTimeInForeground()))
            .map(s->android.text.format.DateUtils.formatElapsedTime(s.getTotalTimeInForeground()/1000)+"   "+s.getPackageName())
            .toArray(String[]::new);
        new AlertDialog.Builder(this).setTitle("Foreground time · Android estimates")
            .setItems(rows,null).setPositiveButton("Done",null).show();
    }
    private void inputs() {
        InputManager manager=getSystemService(InputManager.class);
        StringBuilder info=new StringBuilder();
        for (int id:manager.getInputDeviceIds()) {
            InputDevice input=manager.getInputDevice(id);
            if (input!=null && !input.isVirtual() && input.isExternal())
                info.append(input.getName()).append(input.isEnabled()?" · active":" · inactive").append("\n");
        }
        new AlertDialog.Builder(this).setTitle("External input devices")
            .setMessage(info.length()==0?"No external inputs connected.":info.toString())
            .setPositiveButton("Pair device",(d,i)->open(Settings.ACTION_BLUETOOTH_SETTINGS))
            .setNeutralButton("Keyboards",(d,i)->open(Settings.ACTION_HARD_KEYBOARD_SETTINGS))
            .setNegativeButton("Close",null).show();
    }
    private void tag() {
        android.nfc.NfcAdapter adapter=android.nfc.NfcAdapter.getDefaultAdapter(this);
        if (adapter==null) { toast("No NFC hardware."); return; }
        if (!adapter.isEnabled()) { open(Settings.ACTION_NFC_SETTINGS); return; }
        AlertDialog waiting=new AlertDialog.Builder(this).setTitle("Create an Ask Clank tag")
            .setMessage("Touch an empty, formatted NFC tag. The tag launches Ask Clank and contains no account data.")
            .setNegativeButton("Cancel",null).create();
        waiting.setOnDismissListener(d->adapter.disableReaderMode(this));
        waiting.show();
        adapter.enableReaderMode(this,tag->{
            String result;
            try (android.nfc.tech.Ndef n=android.nfc.tech.Ndef.get(tag)) {
                if (n==null || !n.isWritable()) throw new java.io.IOException();
                n.connect();
                android.nfc.NdefMessage previous=n.getNdefMessage();
                if (previous!=null && (previous.getRecords().length!=1 ||
                        previous.getRecords()[0].getTnf()!=android.nfc.NdefRecord.TNF_EMPTY))
                    result="Tag already contains data. Nothing written.";
                else {
                    n.writeNdefMessage(new android.nfc.NdefMessage(android.nfc.NdefRecord.createMime(
                        "application/vnd.openclank.ask",new byte[]{1})));
                    result="Tag ready. Tap it again to ask Clank.";
                }
            } catch (Exception e) { result="Could not write. Use an empty writable NDEF tag."; }
            String message=result;
            runOnUiThread(()->{ waiting.dismiss(); toast(message); });
        },android.nfc.NfcAdapter.FLAG_READER_NFC_A|android.nfc.NfcAdapter.FLAG_READER_NFC_B|
            android.nfc.NfcAdapter.FLAG_READER_NFC_F|android.nfc.NfcAdapter.FLAG_READER_NFC_V,null);
    }
}
