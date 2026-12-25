package dev.openclank.companion;

import android.app.*;
import android.content.*;
import android.graphics.*;
import android.content.res.ColorStateList;
import android.os.*;
import android.provider.AlarmClock;
import android.provider.Settings;
import android.text.InputType;
import android.view.*;
import android.widget.*;
import java.util.*;
import java.util.concurrent.*;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private final ScheduledExecutorService network = PhoneConnection.network;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private Set<String> allowed;
    private PhoneConnection.Link link;
    private static final int BUDDY_NOTIFICATIONS = 710, BUDDY_OVERLAY = 711, BUDDY_ACCESS = 712;
    private static final int SCAN = 10, FOLDER = 11;
    private static final int BLUE = Brand.SKY;
    private int PAPER, GOLD;
    private Brand brand;
    private ScrollView page;
    private PhoneFolder folder;
    private DeviceClient client;
    private LinearLayout body;
    private TextView status;
    private EditText site, code;
    private volatile boolean active;
    private volatile int generation;
    private boolean busy;
    private SharedPreferences grants;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        link = PhoneConnection.get(this);
        folder = link.folder;
        allowed = link.allowed;
        grants = getSharedPreferences("actions", MODE_PRIVATE);
        client = link.client;
        if (client.confirmed() && client.binding().equals(grants.getString("binding",""))) {
            allowed.addAll(grants.getStringSet("allowed", Collections.emptySet()));
            if (!folder.readable()) allowed.removeAll(List.of("files.list","files.read","files.write"));
            if (!folder.writable()) allowed.remove("files.write");
            if (!PhoneAlarms.ready(this)) allowed.removeAll(Arrays.asList(DeviceClient.ALARMS));
        } else clearGrants();
        client.setCapabilities(allowed.toArray(new String[0]));
        page = new ScrollView(this);
        page.setFillViewport(true);
        page.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets edge = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            v.setPadding(edge.left+dp(16), edge.top+dp(20), edge.right+dp(16), edge.bottom+dp(20));
            return insets;
        });
        body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(20),dp(4),dp(20),dp(24));
        LinearLayout center = new LinearLayout(this);
        center.setGravity(Gravity.CENTER);
        center.addView(body,new LinearLayout.LayoutParams(-1,-2));
        center.addOnLayoutChangeListener((v,l,t,r,b,pl,pt,pr,pb) -> {
            int width = Math.min(r-l,dp(480));
            if (body.getLayoutParams().width != width) {
                body.getLayoutParams().width = width;
                body.requestLayout();
            }
        });
        page.addView(center);
        setContentView(page);
        render("");
    }

    private int dp(int x) { return Math.round(x * getResources().getDisplayMetrics().density); }
    private TextView text(String line, int size, int color) {
        TextView view = new TextView(this);
        view.setText(line);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setTypeface(size>=19 ? brand.bold : brand.regular);
        view.setPadding(0,dp(7),0,dp(7));
        body.addView(view);
        return view;
    }
    private void action(String label, int color, Runnable run) {
        Button button = new Button(this);
        button.setText(label);
        brand.button(button,color);
        button.setOnClickListener(v -> { if (!busy) run.run(); });
        LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-1,-2);
        layout.topMargin = dp(12);
        body.addView(button,layout);
    }
    private EditText input(String hint) {
        EditText view = new EditText(this);
        view.setHint(hint);
        view.setTypeface(brand.regular);
        view.setTextSize(16);
        view.setTextColor(brand.fg);
        view.setHintTextColor((brand.fg & 0xffffff) | 0xb8000000);
        view.setHighlightColor((brand.accent & 0xffffff) | 0x66000000);
        view.setPadding(dp(14),dp(12),dp(14),dp(12));
        view.setMinHeight(dp(50));
        view.setBackground(brand.box(brand.bg,brand.border,7));
        view.setOnFocusChangeListener((v,on) -> v.setBackground(brand.box(brand.bg,on?Brand.SKY:brand.border,7)));
        view.setSingleLine(true);
        view.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        view.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1,-2);
        params.topMargin=dp(9);
        body.addView(view,params);
        return view;
    }
    private void render(String message) {
        boolean paired = client.confirmed() && !client.binding().isEmpty() && client.pending() == null;
        if (!paired) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        body.removeAllViews();
        if (paired) body.postOnAnimation(() -> {
            if (!isDestroyed() && client.confirmed() && client.pending() == null)
                getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        });
        brand=new Brand(this,client.appearance());
        brand.window(this);
        page.setBackground(brand.background());
        body.setBackground(brand.raised(brand.panel));
        PAPER=brand.fg;
        GOLD=brand.accent;
        body.addView(brand.header());
        status = text(message,15,brand.light?PAPER:BLUE);
        if (message.isEmpty() && client.binding().isEmpty()) { status.setText("Companion"); status.setTypeface(brand.bold); }
        status.setGravity(Gravity.CENTER);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        action("Linux and phone tools",BLUE,() -> LinuxTools.show(this));
        action("My alarms",brand.panel,this::alarms);
        action("Android controls",brand.panel,this::androidControls);
        if (client.binding().isEmpty()) {
            text("Pair this phone",24,PAPER);
            text("On your computer, sign in and open Settings → Devices → Pair a device.",16,PAPER);
            action("Scan pairing code",BLUE,() -> startActivityForResult(new Intent(this, ScanActivity.class),SCAN));
            text("Or enter the site and code",15,PAPER).setGravity(Gravity.CENTER);
            site = input("https://openclank.dev");
            code = input("10-character code");
            action("Review connection",GOLD,this::claim);
            return;
        }
        text(client.origin(),19,PAPER);
        text("Account  ·  " + client.account(),17,PAPER);
        JSONObject pending = client.pending();
        if (client.expiredPair()) {
            text("Pairing expired. Forget this connection below, then scan a fresh code and confirm on both screens.",16,PAPER);
        } else if (pending != null) {
            text("Confirm only if the site, account and number match Settings on your other screen.",16,PAPER);
            TextView challenge=text(pending.optString("challenge"),32,Brand.INK);
            challenge.setGravity(Gravity.CENTER);
            challenge.setLetterSpacing(.15f);
            challenge.setBackground(brand.box(Brand.GOLD,Brand.INK,8));
            if (client.waitingForHost())
                text("Phone approved. Choose Confirm pairing in Open Clank Settings on the other screen.",16,PAPER);
            else action("Numbers match · Confirm on phone",BLUE,() -> submit(client::confirm));
        } else {
            text("Screen and Buddy",21,PAPER);
            text("Share a live view with " + client.account() + " on this host. Stop from notifications. For a screenshot, tap floating Buddy over the app you want to explain.",15,PAPER);
            action("Share screen",BLUE,this::project);
            action("Explain this",GOLD,() -> setupScreenshot(0));
            if (!BuddyCapture.connected()) {
                text("If Android blocks Buddy screenshot, open App info → ⋮ → Allow restricted settings only if you trust this installation. Or share a screenshot to Explain this.",15,PAPER);
                action("App info",brand.panel,() -> openBuddySettings(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    android.net.Uri.parse("package:" + getPackageName())),0));
            }
            action("Stop sharing",brand.panel,() -> ScreenShare.stop(this));
            action(BuddyService.isRunning() ? "Hide Buddy" : "Float Buddy",BLUE,this::buddy);
            if (BuddyService.isRunning()) action("Charge reminder",brand.panel,() ->
                new AlertDialog.Builder(this).setTitle("Notify once per charge while Buddy floats")
                    .setItems(new String[]{"Off","80%","90%","100%"},(dialog,i) -> {
                        getSharedPreferences("buddy",MODE_PRIVATE).edit().putInt("charge",new int[]{0,80,90,100}[i]).apply();
                        BuddyService.notifyStatus(this,i==0 ? "Reminder off" : "Reminder set");
                    }).show());
            text("Phone permissions",21,PAPER);
            text("Background access uses the permissions below. Opening apps requires an unlocked screen.",15,PAPER);
            action(PhoneConnection.running() ? "Stop background access" : "Allow while locked",BLUE,() -> {
                if (PhoneConnection.running()) {
                    PhoneConnection.stop(this);
                    render("Background access stopped");
                } else if (notifications()) {
                    startForegroundService(new Intent(this,PhoneConnection.class));
                    ui.postDelayed(() -> {
                        if (active && !busy) render(PhoneConnection.running()
                            ? "Available while locked" : "Enable phone connection notifications and retry");
                    },450);
                }
            });
            toggle("Battery level and charging state","phone.status");
            toggle("Read disk, memory and uptime","phone.diagnostics");
            if (getPackageManager().getLaunchIntentForPackage("com.android.virtualization.terminal") != null)
                toggle("Open Linux Terminal","linux.open");
            toggle("Open Android settings panels","settings.open");
            if (PhoneAlarms.ready(this)) toggle("Manage Companion alarms","alarms.list");
            else action("Set up Companion alarms",BLUE,() -> PhoneAlarms.request(this));
            toggle("Open timers in Clock","timer.open");
            if (getPackageManager().getLaunchIntentForPackage("com.termux") != null)
                toggle("Open Termux","terminal.open");
            if (folder.readable()) {
                if (folder.sharedPath() != null) text(folder.sharedPath(),15,PAPER);
                toggle("Allow new files in shared folder","files.write",folder.writable());
                action("Stop sharing folder",BLUE,() -> {
                    allowed.removeAll(List.of("files.list","files.read","files.write"));
                    updateGrants();
                    folder.clear();
                    render("Folder removed");
                });
            } else {
                String owner = client.binding();
                action("Share phone storage",BLUE,() -> SharedFolderPicker.show(this, file -> {
                    if (!client.confirmed() || !owner.equals(client.binding())) return;
                    folder.select(file);
                    shareForReading();
                }));
                action("Share via Android folder picker",BLUE,() -> startActivityForResult(
                new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION |
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION), FOLDER));
            }
            action("Disconnect and revoke",Brand.CORAL,() -> submit(() -> { client.revoke(); clearGrants(); }));
        }
        action("Forget on this phone",brand.panel,() -> new AlertDialog.Builder(this)
            .setMessage("Remove this phone’s key and permissions? Also revoke it in Open Clank Settings.")
            .setPositiveButton("Forget",(d,n) -> submit(() -> { client.forget(); clearGrants(); }))
            .setNegativeButton("Cancel",null).show());
    }

    private void showAlarmDialog(AlertDialog dialog, boolean privateLabels) {
        if (privateLabels) dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.show();
    }

    private void alarms() {
        if (!PhoneAlarms.ready(this)) { PhoneAlarms.request(this); return; }
        try {
            org.json.JSONArray rows = PhoneAlarms.perform(this,"alarms.list",new JSONObject()).getJSONArray("alarms");
            String[] entries = new String[rows.length()+1];
            entries[0] = "Add a one-time alarm";
            for (int i=0; i<rows.length(); i++) {
                JSONObject row = rows.getJSONObject(i);
                entries[i+1] = row.getString("time") + " · " + row.getString("label")
                    + (row.getBoolean("enabled") ? "" : " · Off");
            }
            showAlarmDialog(new AlertDialog.Builder(this).setTitle("Companion alarms").setItems(entries,(d,i) -> {
                if (i==0) {
                    java.time.LocalTime now = java.time.LocalTime.now().plusMinutes(25);
                    new TimePickerDialog(this,(v,h,m) -> {
                        try {
                            changeAlarm("create",new JSONObject().put("label","Reminder").put("days",new org.json.JSONArray())
                                .put("time",String.format(Locale.ROOT,"%02d:%02d",h,m)));
                        } catch (org.json.JSONException ignored) { status.setText("Invalid time"); }
                    }, now.getHour(),now.getMinute(),true).show();
                } else {
                    JSONObject row = rows.optJSONObject(i-1);
                    boolean on = row.optBoolean("enabled");
                    showAlarmDialog(new AlertDialog.Builder(this).setTitle(entries[i])
                        .setPositiveButton(on?"Disable":"Enable",(dlg,k) -> changeAlarm(on?"disable":"enable",row))
                        .setNeutralButton("Delete",(dlg,k) -> changeAlarm("delete",row))
                        .setNegativeButton("Cancel",null).create(),true);
                }
            }).create(),rows.length()>0);
        } catch (Exception failure) { status.setText("Check Companion alarm access and try again."); }
    }

    private void changeAlarm(String operation, JSONObject params) {
        try {
            PhoneAlarms.perform(this,"alarms."+operation,params);
            alarms();
        } catch (Exception error) { status.setText("Alarm changed or permission lost. Reopen My alarms."); }
    }

    private void androidControls() {
        android.net.Uri app = android.net.Uri.parse("package:" + getPackageName());
        String[] labels = {
            "Default apps → Digital assistant",
            "Wi-Fi and internet",
            "Volume",
            "Data Saver exception",
            "Companion notifications",
            "Alarms and reminders",
            "Display over other apps",
            "All files access"
        };
        Intent[] targets = {
            new Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS),
            new Intent(Settings.Panel.ACTION_INTERNET_CONNECTIVITY),
            new Intent(Settings.Panel.ACTION_VOLUME),
            new Intent(Settings.ACTION_IGNORE_BACKGROUND_DATA_RESTRICTIONS_SETTINGS,app),
            new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE,getPackageName()),
            new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,app),
            new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,app),
            new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,app)
        };
        new AlertDialog.Builder(this).setTitle("Android controls")
            .setItems(labels,(dialog,index) -> {
                try {
                    startActivity(targets[index]);
                } catch (ActivityNotFoundException | SecurityException unavailable) {
                    Toast.makeText(this,"Open Android Settings and search for " + labels[index],Toast.LENGTH_LONG).show();
                }
            }).setNegativeButton("Close",null).show();
    }

    private boolean notifications() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS},705);
            return false;
        }
        return true;
    }

    private void openBuddySettings(Intent intent, int step) {
        try {
            if (step == 0) startActivity(intent);
            else startActivityForResult(intent,step);
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            status.setText("Open Android Settings manually or share a screenshot to Explain this.");
        }
    }

    // Advance after a grant only. Backing out must never reopen the same page or take a screenshot.
    private void setupScreenshot(int previous) {
        if (!client.confirmed() || !BuddyCapture.unlocked(this)) return;
        if (!getSystemService(NotificationManager.class).areNotificationsEnabled()) {
            if (previous == 0) openBuddySettings(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE,getPackageName()),BUDDY_NOTIFICATIONS);
            return;
        }
        if (!Settings.canDrawOverlays(this)) {
            if (previous < BUDDY_OVERLAY) openBuddySettings(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                android.net.Uri.parse("package:" + getPackageName())),BUDDY_OVERLAY);
            return;
        }
        if (!BuddyCapture.connected()) {
            if (previous < BUDDY_ACCESS) openBuddySettings(BuddyCapture.accessibility(this),BUDDY_ACCESS);
            return;
        }
        if (!BuddyService.isRunning() && !BuddyService.start(this)) {
            status.setText("Could not start floating Buddy. Try Float Buddy again.");
            return;
        }
        Toast.makeText(this,"Tap floating Buddy over the content, choose Explain this, then drag to select.",Toast.LENGTH_LONG).show();
        ui.postDelayed(() -> { if (active && !busy) render(""); },400);
    }

    private void buddy() {
        if (BuddyService.isRunning()) BuddyService.stop(this);
        else if (!notifications()) return;
        else if (!Settings.canDrawOverlays(this)) {
            startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                android.net.Uri.parse("package:" + getPackageName())));
            return;
        } else BuddyService.start(this);
        ui.postDelayed(() -> { if (active && !busy) render(status.getText().toString()); },400);
    }

    private void project() {
        if (!active || busy || !client.confirmed() || !notifications()) return;
        new AlertDialog.Builder(this).setTitle("Share your screen?")
            .setMessage("Allow live viewing for up to 10 minutes. Stop from the notification.\n\n" + client.account() + " · " + client.origin())
            .setPositiveButton("Continue",(d,n) -> submit(() -> {
                if (!client.hello()) throw new java.io.IOException();
                ui.post(() -> { if (active && client.confirmed()) ScreenShare.request(this); });
            })).setNegativeButton("Cancel",null).show();
    }

    private void claim() {
        String origin = site.getText().toString().trim();
        String token = code.getText().toString().trim().toUpperCase(Locale.ROOT);
        if (!DeviceClient.validOrigin(origin) || !token.matches("[A-HJ-NP-Z2-9]{10}")) {
            status.setText("Check the HTTPS site and the 10-character code in Settings.");
            return;
        }
        submit(() -> client.claim(origin,token));
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request,result,data);
        if (request >= BUDDY_NOTIFICATIONS && request <= BUDDY_ACCESS) {
            ui.postDelayed(() -> {
                if (active && !isFinishing() && !isDestroyed()) setupScreenshot(request);
            },350);
            return;
        }
        if (ScreenShare.result(this,request,result,data,client)) return;
        if (result != RESULT_OK || data == null) return;
        if (request == SCAN && client.binding().isEmpty()) {
            String[] fields = PairingCode.parse(data.getStringExtra("qr"));
            if (fields == null) { status.setText("Scan a pairing code from Open Clank Settings."); return; }
            site.setText(fields[1]);
            code.setText(fields[2]);
            status.setText("Check the site, then tap Review connection.");
        } else if (request == FOLDER && client.confirmed()) {
            try {
                folder.select(data.getData(),data.getFlags());
                shareForReading();
            } catch (RuntimeException failure) { status.setText("Choose a folder with persistent read access."); }
        }
    }

    private void toggle(String label, String method) { toggle(label,method,true); }
    private void toggle(String label,String method,boolean enabled) {
        Switch view = new Switch(this);
        view.setText(label);
        view.setTextColor(brand.fg);
        view.setTypeface(brand.regular);
        view.setTextSize(16);
        view.setSwitchPadding(dp(14));
        int[][] states={{android.R.attr.state_checked},{}};
        view.setThumbTintList(new ColorStateList(states,new int[]{Brand.LIME,brand.fg}));
        view.setTrackTintList(new ColorStateList(states,new int[]{Brand.SKY,brand.border}));
        view.setMinHeight(dp(52));
        view.setEnabled(enabled);
        view.setChecked(allowed.contains(method));
        view.setOnCheckedChangeListener((v,on) -> {
            if (method.equals("alarms.list")) {
                if (on) allowed.addAll(Arrays.asList(DeviceClient.ALARMS));
                else allowed.removeAll(Arrays.asList(DeviceClient.ALARMS));
            } else if (on) allowed.add(method); else allowed.remove(method);
            updateGrants();
        });
        body.addView(view);
    }
    private void shareForReading() {
        allowed.addAll(List.of("files.list","files.read"));
        allowed.remove("files.write");
        updateGrants();
        render("Sharing for reading");
    }

    private void clearGrants() {
        PhoneConnection.stop(this);
        ScreenShare.stop(this);
        BuddyService.stop(this);
        allowed.clear();
        grants.edit().clear().apply();
        folder.clear();
    }
    private void updateGrants() {
        grants.edit().putString("binding",client.binding()).putStringSet("allowed",new HashSet<>(allowed)).apply();
        client.setCapabilities(allowed.toArray(new String[0]));
        restart();
    }

    @Override public void onResume() {
        super.onResume();
        active = true;
        link.generation++;
        link.interactive = this::perform;
        client.setForeground(false);
        client.setAppearanceListener(() -> ui.post(() -> {
            if (!isDestroyed() && client.confirmed() && !busy) render(status.getText().toString());
        }));

        if (!busy && client.expiredPair()) render("Pairing expired");
        if (client.confirmed() && !busy) {
            boolean changed = !PhoneAlarms.ready(this) && allowed.removeAll(Arrays.asList(DeviceClient.ALARMS));
            if (!folder.readable()) changed |= allowed.removeAll(List.of("files.list","files.read","files.write"));
            else if (!folder.writable()) changed |= allowed.remove("files.write");
            if (changed) {
                grants.edit().putStringSet("allowed",new HashSet<>(allowed)).apply();
                client.setCapabilities(allowed.toArray(new String[0]));
            }
            render("");
        }
        client.setForeground(true);
        restart();
    }
    @Override public void onPause() {
        active = false;
        generation++;
        link.pause();
        super.onPause();
    }


    private interface Operation { void run() throws Exception; }
    private void submit(Operation operation) {
        if (busy || !active) return;
        busy = true;
        generation++;
        client.setForeground(false);
        client.setForeground(true);
        status.setText("Connecting…");
        for (int i=0; i<body.getChildCount(); i++) body.getChildAt(i).setEnabled(false);
        network.execute(() -> {
            String result = "";
            try { operation.run(); }
            catch (Exception failure) { result = explain(failure); }
            String message = result;
            ui.post(() -> {
                if (isDestroyed()) return;
                busy = false;
                render(message);
                if (message.isEmpty()) restart();
            });
        });
    }

    private String explain(Exception failure) {
        if (failure instanceof DeviceClient.HttpError http) return switch (http.status) {
            case 401 -> "Check the phone clock and try again.";
            case 409 -> "Permissions changed. Reopen Companion and check the paired account.";
            case 403,410 -> "Code expired or access revoked. Forget this connection and pair again.";
            case 429 -> "Too many attempts. Wait before retrying.";
            default -> "Instance returned HTTP " + http.status + ". Check the server version.";
        };
        return "Could not connect. Check the site and network, then reopen the app.";
    }

    private void restart() {
        int ticket = ++generation;
        if (active && !busy && (client.confirmed() || client.waitingForHost())) {
            status.setText("Connecting…");
            network.execute(() -> listen(ticket,true));
        }
    }
    private void update(int ticket,String message) {
        ui.post(() -> { if (generation == ticket) status.setText(message); });
    }
    private void listen(int ticket,boolean start) {
        if (ticket != generation || !active) return;
        try {
            boolean completing = client.waitingForHost();
            if (start && !client.hello()) {
                update(ticket,"Confirm the matching number in Open Clank Settings.");
                if (generation == ticket) network.schedule(() -> listen(ticket,true),2,TimeUnit.SECONDS);
                return;
            }
            if (completing) ui.post(() -> {
                if (ticket == generation && active && client.confirmed()) {
                    grants.edit().putString("binding",client.binding()).apply();
                    render("Paired");
                }
            });
            if (start) update(ticket,"Connected · waiting for requests");
            client.poll();
            if (ticket == generation) network.execute(() -> listen(ticket,false));
        } catch (Exception failure) {
            if (client.expiredPair()) {
                ui.post(() -> { if (ticket == generation && active) render("Pairing expired"); });
                return;
            }
            update(ticket,explain(failure));
            if (ticket != generation || !active) return;
            if (failure instanceof DeviceClient.HttpError http && http.status < 500 && http.status != 429) return;
            network.schedule(() -> listen(ticket,true),failure instanceof DeviceClient.HttpError ? 60 : 15,TimeUnit.SECONDS);
        }
    }

    private void checkAllowed(String method) {
        if (!active || !allowed.contains(method) || getSystemService(KeyguardManager.class).isDeviceLocked())
            throw new SecurityException();
    }
    private JSONObject perform(String method, JSONObject params) throws Exception {
        checkAllowed(method);
        Intent intent = switch (method) {
            case "settings.open" -> new Intent(switch (params.getString("panel")) {
                case "wifi" -> Settings.ACTION_WIFI_SETTINGS;
                case "bluetooth" -> Settings.ACTION_BLUETOOTH_SETTINGS;
                case "display" -> Settings.ACTION_DISPLAY_SETTINGS;
                case "sound" -> Settings.ACTION_SOUND_SETTINGS;
                case "battery" -> Settings.ACTION_BATTERY_SAVER_SETTINGS;
                case "apps" -> Settings.ACTION_APPLICATION_SETTINGS;
                case "accessibility" -> Settings.ACTION_ACCESSIBILITY_SETTINGS;
                default -> throw new UnsupportedOperationException();
            });
            case "timer.open" -> {
                int seconds = params.getInt("seconds");
                if (seconds < 1 || seconds > 86400) throw new SecurityException();
                yield new Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH,seconds)
                    .putExtra(AlarmClock.EXTRA_SKIP_UI,false);
            }
            case "linux.open" -> getPackageManager().getLaunchIntentForPackage("com.android.virtualization.terminal");
            case "terminal.open" -> getPackageManager().getLaunchIntentForPackage("com.termux");
            default -> throw new UnsupportedOperationException();
        };
        if (intent == null) throw new UnsupportedOperationException();
        FutureTask<Boolean> launch = new FutureTask<>(() -> {
            checkAllowed(method);
            try { startActivity(intent); return true; }
            catch (ActivityNotFoundException absent) { return false; }
        });
        ui.post(launch);
        try {
            if (!launch.get(3,TimeUnit.SECONDS)) throw new UnsupportedOperationException();
        } finally { launch.cancel(false); }
        return new JSONObject().put("ok",true);
    }
}
