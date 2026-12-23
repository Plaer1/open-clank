package dev.openclank.companion;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Application;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.ArrayAdapter;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;

/** Fixed phone diagnostics. Root requires a local confirmation for each invocation. */
final class LinuxTools {
    private static final String TERMINAL = "com.android.virtualization.terminal";
    private static final String TOYBOX = "/system/bin/toybox";
    private static final String[] CHECKS = {"Disk space", "Memory", "Uptime", "Kernel", "Identity"};
    private static final String[] COMMANDS = {"df -h /data", "free -m", "uptime", "uname -r", "id"};

    private final Activity activity;
    private final LinearLayout body;
    private final TextView result;
    private final String busybox = executable("busybox");
    private final String su = executable("su");
    private final Job job = new Job();
    private boolean running;
    private AlertDialog confirm, panel;

    static void show(Activity activity) {
        new LinuxTools(activity).open();
    }

    static JSONObject diagnostic(String report) throws Exception {
        int index = switch (report) {
            case "disk" -> 0;
            case "memory" -> 1;
            case "uptime" -> 2;
            default -> throw new UnsupportedOperationException();
        };
        Job job = new Job();
        String busy = executable("busybox");
        if (busy != null) {
            try {
                return result("busybox", job.execute(busy + " " + COMMANDS[index], null));
            } catch (IOException | SecurityException unavailable) {
                if (Thread.currentThread().isInterrupted()) throw unavailable;
            }
        }
        return result("toybox", job.execute(TOYBOX + " " + COMMANDS[index], null));
    }

    private static JSONObject result(String tool, String output) throws Exception {
        return new JSONObject().put("tool", tool).put("output", output.substring(0, Math.min(4096, output.length())));
    }

    private LinuxTools(Activity activity) {
        this.activity = activity;
        body = new LinearLayout(activity);
        body.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(20 * activity.getResources().getDisplayMetrics().density);
        body.setPadding(padding, 0, padding, padding);
        result = new TextView(activity);
        result.setTypeface(Typeface.MONOSPACE);
        result.setTextIsSelectable(true);
    }

    private static String executable(String name) {
        for (String dir : new String[]{"/system/bin/", "/system_ext/bin/", "/system/xbin/", "/sbin/"}) {
            File binary = new File(dir, name);
            if (binary.isFile() && binary.canExecute()) return binary.getPath();
        }
        return null;
    }

    private Intent terminal() {
        PackageManager pm = activity.getPackageManager();
        try {
            ApplicationInfo app = pm.getApplicationInfo(TERMINAL, 0);
            if ((app.flags & (ApplicationInfo.FLAG_SYSTEM | ApplicationInfo.FLAG_UPDATED_SYSTEM_APP)) != 0)
                return pm.getLaunchIntentForPackage(TERMINAL);
        } catch (PackageManager.NameNotFoundException absent) {
            // The optional Android VM terminal may be disabled or absent.
        }
        return null;
    }

    private void open() {
        Intent launch = terminal();
        text("Linux virtual machine", 19);
        text("Android Terminal runs a separate Linux system. Finish its first-run download, then use its shell for development. Root inside the VM only applies to the VM.", 15);
        if (launch == null) {
            text("On supported phones, enable Developer options by tapping Build number seven times in About phone. In Developer options, enable Linux development environment, then reopen this panel. If missing, check for a system update or use Termux separately.", 15);
            button("Developer options", v -> start(new Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)));
        } else {
            button("Open Android Terminal", v -> start(launch));
            button("Prepare a Linux session", v -> {
                String command = "if command -v tmux >/dev/null; then tmux new-session -A -s clank; else echo 'Install tmux with sudo apt install tmux'; fi";
                new AlertDialog.Builder(activity).setTitle("Resume a clank terminal")
                    .setMessage("Paste this in Debian to create or resume a persistent session. It lasts while the VM runs.\n\n" + command)
                    .setPositiveButton("Copy and open", (dlg,n) -> {
                        activity.getSystemService(android.content.ClipboardManager.class)
                            .setPrimaryClip(android.content.ClipData.newPlainText("Linux session", command));
                        start(launch);
                    }).setNegativeButton("Cancel", null).show();
            });
        }
        text("Android phone", 19);
        text((busybox == null ? "No accessible BusyBox. Using Android Toybox." :
                "BusyBox found at " + busybox + ". Unavailable applets fall back to Toybox for regular checks.")
                + " Results from this panel stay on the phone. A separate permission controls paired reports.", 15);
        Spinner choice = new Spinner(activity);
        choice.setAdapter(new ArrayAdapter<>(activity, android.R.layout.simple_spinner_dropdown_item, CHECKS));
        body.addView(choice);
        button("Run as app", v -> run(choice.getSelectedItemPosition(), false));
        if (su != null) {
            button("Review root check", v -> {
                int index = choice.getSelectedItemPosition();
                if (running || index < 0) return;
                confirm = new AlertDialog.Builder(activity)
                        .setTitle("Run one check as root?")
                        .setMessage("This requests superuser access on the Android phone. Choose a one-time grant in your root manager.\n\n"
                                + su + " -c '" + command(index) + "'")
                        .setPositiveButton("Run once", (d, which) -> run(index, true))
                        .setNegativeButton("Cancel", null).create();
                confirm.show();
                confirm.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            });
        } else {
            text("No accessible su. Regular checks work without root.", 14);
        }
        body.addView(result);
        ScrollView scroll = new ScrollView(activity);
        scroll.addView(body);
        panel = new AlertDialog.Builder(activity).setTitle("Linux tools").setView(scroll)
                .setNegativeButton("Close", null).create();
        Application.ActivityLifecycleCallbacks lifecycle = new Application.ActivityLifecycleCallbacks() {
            public void onActivityStopped(Activity a) { panel.dismiss(); }
            public void onActivityCreated(Activity a, Bundle b) {}
            public void onActivityStarted(Activity a) {}
            public void onActivityResumed(Activity a) {}
            public void onActivityPaused(Activity a) {}
            public void onActivitySaveInstanceState(Activity a, Bundle b) {}
            public void onActivityDestroyed(Activity a) {}
        };
        panel.setOnDismissListener(d -> {
            job.closed = true;
            if (confirm != null) confirm.dismiss();
            activity.unregisterActivityLifecycleCallbacks(lifecycle);
            Process active = job.process;
            if (active != null) active.destroyForcibly();
        });
        panel.show();

        activity.registerActivityLifecycleCallbacks(lifecycle);
    }

    private void start(Intent intent) {
        try { activity.startActivity(intent); }
        catch (android.content.ActivityNotFoundException | SecurityException unavailable) {
            Toast.makeText(activity, "This screen is unavailable. Check Android Settings.", Toast.LENGTH_LONG).show();
        }
    }

    private void text(String content, int size) {
        TextView label = new TextView(activity);
        label.setTextSize(size);
        label.setText(content);
        label.setPadding(0, 16, 0, 12);
        body.addView(label);
    }

    private void button(String label, View.OnClickListener action) {
        Button button = new Button(activity);
        button.setText(label);
        button.setOnClickListener(action);
        body.addView(button);
    }

    private String command(int index) {
        return (busybox == null ? TOYBOX : busybox) + " " + COMMANDS[index];
    }

    private void run(int index, boolean root) {
        if (root) panel.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        if (index < 0 || index >= COMMANDS.length || running || job.closed || activity.isFinishing()) return;
        running = true;
        result.setText(root ? "Waiting for your root manager…" : "Checking…");
        new Thread(() -> {
            String output;
            try {
                output = (root ? "# " : "$ ") + command(index) + "\n"
                        + job.execute(command(index), root ? su : null);
            } catch (IOException | SecurityException failure) {
                output = root ? "Root check denied or unavailable." : "Check unavailable on this Android build.";
                if (!root && busybox != null && !job.closed) {
                    try {
                        String fallback = TOYBOX + " " + COMMANDS[index];
                        output = "$ " + fallback + "\n" + job.execute(fallback, null);
                    }
                    catch (IOException | SecurityException ignored) {}
                }
            }
            String message = output;
            activity.runOnUiThread(() -> {
                running = false;
                if (!job.closed) result.setText(message);
            });
        }, "phone-diagnostic").start();
    }

    private static final class Job {
        private volatile boolean closed;
        private volatile Process process;

        private String execute(String command, String su) throws IOException {
            if (closed) throw new IOException();
            String[] args = su != null ? new String[]{su, "-c", command} : command.split(" ");
            Process child = new ProcessBuilder(args).redirectErrorStream(true).start();
            process = child;
            try (InputStream stream = child.getInputStream()) {
                child.getOutputStream().close();
                if (closed || !child.waitFor(su != null ? 30 : 5, TimeUnit.SECONDS) || child.exitValue() != 0)
                    throw new IOException();
                byte[] bytes = new byte[8192];
                int count = 0;
                while (count < bytes.length && stream.available() > 0) {
                    int n = stream.read(bytes, count, bytes.length - count);
                    if (n <= 0) break;
                    count += n;
                }
                if (count == 0) throw new IOException();
                return new String(bytes, 0, count, StandardCharsets.UTF_8);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new IOException(interrupted);
            } finally {
                child.destroyForcibly();
                process = null;
            }
        }
    }
}
