package dev.openclank.companion;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.provider.Settings;
import android.view.WindowManager;
import android.widget.Toast;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/** Phone-only path selection for shared volumes that the system tree picker restricts. */
final class SharedFolderPicker {
    private final Activity activity;
    private final SharedStorage storage;
    private final Consumer<File> selected;

    private boolean localOnly;
    static void local(Activity activity, Consumer<File> selected) {
        SharedFolderPicker picker = new SharedFolderPicker(activity, selected);
        picker.localOnly = true;
        if (Environment.isExternalStorageManager()) picker.browse(null, null);
        else picker.requestAccess();
    }

    static void show(Activity activity, Consumer<File> selected) {
        SharedFolderPicker picker = new SharedFolderPicker(activity, selected);
        if (Environment.isExternalStorageManager()) picker.browse(null, null);
        else picker.requestAccess();
    }

    private SharedFolderPicker(Activity activity, Consumer<File> selected) {
        this.activity = activity;
        this.storage = new SharedStorage(activity);
        this.selected = selected;
    }

    private void requestAccess() {
        new AlertDialog.Builder(activity).setTitle("Allow access to shared storage?")
                .setMessage("Android’s All files access lets Companion read and write shared storage, including Download and storage roots. This does not share anything yet. Return here and open this picker again to choose one folder.\n\nFor narrower access, cancel and use the system folder picker instead. You can revoke All files access in Android Settings.")
                .setPositiveButton("Open Settings", (d, which) -> {
                    try {
                        activity.startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                                Uri.parse("package:" + activity.getPackageName())));
                    } catch (ActivityNotFoundException | SecurityException unavailable) {
                        try {
                            activity.startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
                        } catch (ActivityNotFoundException | SecurityException absent) {
                            message("Find All files access under Special app access in Android Settings.");
                        }
                    }
                }).setNegativeButton("Cancel", null).show();
    }

    private void browse(File root, File folder) {
        AlertDialog loading = new AlertDialog.Builder(activity).setMessage("Finding folders…")
                .setNegativeButton("Cancel", null).show();
        new Thread(() -> {
            List<File> dirs = new ArrayList<>();
            try {
                if (folder == null) dirs.addAll(storage.volumes());
                else try (Cursor rows = storage.children(root, folder, true, 0)) {
                    while (rows.moveToNext()) dirs.add(new File(folder, rows.getString(1)));
                }
            } catch (IOException | SecurityException denied) {
                activity.runOnUiThread(() -> {
                    if (!loading.isShowing()) return;
                    loading.dismiss();
                    message("Folder unavailable. Check storage access or choose another folder.");
                });
                return;
            }
            activity.runOnUiThread(() -> {
                if (!loading.isShowing() || activity.isFinishing() || activity.isDestroyed()) return;
                loading.dismiss();
                if (folder == null && dirs.isEmpty()) {
                    message("No mounted shared storage is available.");
                    return;
                }
                String[] choices = new String[dirs.size()];
                for (int i = 0; i < choices.length; i++)
                    choices[i] = folder == null ? dirs.get(i).getPath() : dirs.get(i).getName();
                AlertDialog.Builder builder = new AlertDialog.Builder(activity)
                        .setTitle(folder == null ? "Choose shared storage" : folder.getPath())
                        .setItems(choices, (d, i) -> browse(root == null ? dirs.get(i) : root, dirs.get(i)))
                        .setNegativeButton("Cancel", null);
                if (folder != null) {
                    builder.setNeutralButton("Up", (d, i) -> {
                        if (folder.equals(root)) browse(null, null);
                        else browse(root, folder.getParentFile());
                    });
                    builder.setPositiveButton("Choose folder", (d, i) -> confirm(root, folder));
                }
                secure(builder);
            });
        }, "shared-folders").start();
    }

    private void confirm(File root, File folder) {
        if (localOnly) { selected.accept(folder); return; }
        String scope = root.equals(folder) ? "This shares the entire accessible storage volume."
                : "This shares all accessible files and subfolders in this folder.";
        secure(new AlertDialog.Builder(activity).setTitle("Share for reading?")
                .setMessage(folder.getPath() + "\n\n" + scope
                        + " The paired account can browse and download files. Creating files needs separate permission.")
                .setPositiveButton("Share for reading", (d, i) -> {
                    try { selected.accept(folder); }
                    catch (SecurityException denied) { message("Folder unavailable. Check storage access."); }
                }).setNegativeButton("Cancel", null));
    }

    private static void secure(AlertDialog.Builder builder) {
        AlertDialog dialog = builder.create();
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.show();
    }

    private void message(String text) {
        Toast.makeText(activity, text, Toast.LENGTH_LONG).show();
    }
}
