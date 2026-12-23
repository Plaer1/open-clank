package dev.openclank.companion;

import android.content.Context;
import android.database.MatrixCursor;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.os.storage.StorageManager;
import android.os.storage.StorageVolume;
import android.provider.DocumentsContract.Document;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructStat;

import java.io.File;
import java.io.FileDescriptor;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** Optional direct access. Only mounted Android shared volumes can anchor a selection. */
final class SharedStorage {
    private final StorageManager storage;

    SharedStorage(Context context) {
        storage = context.getSystemService(StorageManager.class);
    }

    List<File> volumes() {
        List<File> roots = new ArrayList<>();
        if (!Environment.isExternalStorageManager()) return roots;
        for (StorageVolume volume : storage.getStorageVolumes()) {
            File root = volume.getDirectory();
            if (root != null && (Environment.MEDIA_MOUNTED.equals(volume.getState())
                    || Environment.MEDIA_MOUNTED_READ_ONLY.equals(volume.getState()))) roots.add(root);
        }
        return roots;
    }

    private File volume(File path) {
        for (File root : volumes()) if (path.toPath().startsWith(root.toPath())) return root;
        throw new SecurityException();
    }

    private static boolean allowed(File volume, File parent, String name) {
        if (!PhoneFolder.validName(name)) return false;
        // Android/media is user-visible. Keep app data, expansion files and sandboxes private.
        return !volume.equals(parent.getParentFile()) || !"Android".equalsIgnoreCase(parent.getName())
                || "media".equalsIgnoreCase(name);
    }

    // Pin each traversed directory. A renamed ancestor cannot redirect the next lookup through a link.
    private static File pinned(ParcelFileDescriptor directory) {
        return new File("/proc/self/fd/" + directory.getFd());
    }

    private static ParcelFileDescriptor open(File path, int flags, boolean folder) throws IOException {
        try {
            FileDescriptor fd = Os.open(path.getPath(), flags | OsConstants.O_NOFOLLOW
                    | OsConstants.O_NONBLOCK | OsConstants.O_CLOEXEC, 0600);
            try {
                int mode = Os.fstat(fd).st_mode;
                if (!(folder ? OsConstants.S_ISDIR(mode) : OsConstants.S_ISREG(mode)))
                    throw new SecurityException();
                return ParcelFileDescriptor.dup(fd);
            } finally {
                Os.close(fd);
            }
        } catch (ErrnoException denied) {
            throw new IOException(denied);
        }
    }

    private ParcelFileDescriptor directory(File root, File folder) throws IOException {
        File volume = volume(root);
        if (!folder.toPath().startsWith(root.toPath()) || !root.toPath().normalize().equals(root.toPath())
                || !folder.toPath().normalize().equals(folder.toPath())) throw new SecurityException();
        File current = volume;
        ParcelFileDescriptor fd = open(volume, OsConstants.O_RDONLY, true);
        try {
            if (!volume.equals(folder)) {
                for (var component : volume.toPath().relativize(folder.toPath())) {
                    String name = component.toString();
                    if (!allowed(volume, current, name)) throw new SecurityException();
                    ParcelFileDescriptor previous = fd;
                    fd = open(new File(pinned(previous), name), OsConstants.O_RDONLY, true);
                    previous.close();
                    current = new File(current, name);
                }
            }
            return fd;
        } catch (IOException | RuntimeException failure) {
            fd.close();
            throw failure;
        }
    }

    boolean accessible(File folder, boolean write) {
        try (ParcelFileDescriptor fd = directory(folder, folder)) {
            return !write || pinned(fd).canWrite();
        } catch (IOException | SecurityException denied) {
            return false;
        }
    }

    MatrixCursor children(File root, File parent, boolean directoriesOnly, int start) throws IOException {
        File volume = volume(root);
        MatrixCursor rows = new MatrixCursor(new String[]{"position", "name", "folder", "size"});
        try (ParcelFileDescriptor fd = directory(root, parent)) {
            File dir = pinned(fd);
            String[] names = dir.list();
            if (names == null) throw new IOException();
            Arrays.sort(names);
            for (int i = start; i < names.length; i++) {
                String name = names[i];
                if (!allowed(volume, parent, name)) continue;
                StructStat info;
                try {
                    info = Os.lstat(new File(dir, name).getPath());
                } catch (ErrnoException vanished) {
                    continue;
                }
                boolean folder = OsConstants.S_ISDIR(info.st_mode);
                if (!folder && (directoriesOnly || !OsConstants.S_ISREG(info.st_mode))) continue;
                rows.addRow(new Object[]{i, name, folder ? Document.MIME_TYPE_DIR : "", folder ? -1L : info.st_size});
                if (!directoriesOnly && rows.getCount() == 33) break;
            }
        }
        return rows;
    }

    InputStream read(File root, File file) throws IOException {
        File parent = file.getParentFile();
        if (!allowed(volume(root), parent, file.getName())) throw new SecurityException();
        try (ParcelFileDescriptor fd = directory(root, parent)) {
            return new ParcelFileDescriptor.AutoCloseInputStream(
                    open(new File(pinned(fd), file.getName()), OsConstants.O_RDONLY, false));
        }
    }

    OutputStream create(File root, File parent, String name) throws IOException {
        if (!allowed(volume(root), parent, name)) throw new SecurityException();
        try (ParcelFileDescriptor fd = directory(root, parent)) {
            return new ParcelFileDescriptor.AutoCloseOutputStream(open(new File(pinned(fd), name),
                    OsConstants.O_WRONLY | OsConstants.O_CREAT | OsConstants.O_EXCL, false));
        }
    }
}
