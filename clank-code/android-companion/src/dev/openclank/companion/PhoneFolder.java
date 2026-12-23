package dev.openclank.companion;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.UUID;

/** One local selection, either a SAF tree or a shared-volume directory. Only opaque IDs leave the phone. */
final class PhoneFolder {
    private static final int READ = Intent.FLAG_GRANT_READ_URI_PERMISSION;
    private static final int WRITE = Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private static final int LIMIT = 64 * 1024 * 1024;
    private static final int CHUNK = 24576;
    private static final String[] COLUMNS = {Document.COLUMN_DOCUMENT_ID,
            Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE};

    private final ContentResolver resolver;
    private final SharedPreferences prefs;
    private final File cache;
    private Uri tree;
    private final SharedStorage storage;
    private File shared;
    private final LinkedHashMap<String, Uri> handles = new LinkedHashMap<>(128, .75f, true);
    private String cursorToken;
    private Uri cursorParent;
    private int cursorRow;
    private RandomAccessFile staging;
    private Uri uploadParent;
    private String uploadName, uploadId;

    PhoneFolder(Context context) {
        resolver = context.getContentResolver();
        storage = new SharedStorage(context);
        cache = context.getCacheDir();
        prefs = context.getSharedPreferences("phone-folder", Context.MODE_PRIVATE);
        String saved = prefs.getString("tree", null);
        if (saved != null) tree = Uri.parse(saved);
        String path = prefs.getString("shared", null);
        if (path != null && tree == null) shared = new File(path);
    }

    synchronized String sharedPath() {
        return shared == null ? null : shared.getPath();
    }

    synchronized void select(File folder) {
        if (!storage.accessible(folder, false)) throw new SecurityException();
        Uri old = tree;
        reset();
        tree = null;
        shared = folder;
        prefs.edit().clear().putString("shared", folder.getPath()).apply();
        if (old != null) release(old);
    }

    synchronized void select(Uri uri, int intentFlags) {
        int flags = intentFlags & (READ | WRITE);
        if (uri == null || !"content".equals(uri.getScheme()) || !DocumentsContract.isTreeUri(uri)
                || (flags & READ) == 0) throw new SecurityException();
        resolver.takePersistableUriPermission(uri, flags);
        Uri old = tree;
        reset();
        shared = null;
        tree = uri;
        prefs.edit().clear().putString("tree", uri.toString()).putInt("flags", flags).apply();
        if (old != null && !old.equals(uri)) release(old);
    }

    synchronized void clear() {
        Uri old = tree;
        tree = null;
        shared = null;
        reset();
        prefs.edit().clear().apply();
        if (old != null) release(old);
    }

    private void release(Uri uri) {
        try {
            resolver.releasePersistableUriPermission(uri, READ | WRITE);
        } catch (SecurityException revoked) {
            // The user may already have revoked this grant in Android settings.
        }
    }

    private void reset() {
        handles.clear();
        cursorParent = uploadParent = null;
        cursorToken = null;
        discardUpload();
    }

    private void discardUpload() {
        if (staging != null) {
            try { staging.close(); } catch (IOException ignored) {}
            staging = null;
        }
    }

    synchronized boolean readable() { return granted(READ); }
    synchronized boolean writable() { return granted(READ | WRITE); }

    private boolean granted(int flags) {
        if (shared != null) return storage.accessible(shared, (flags & WRITE) != 0);
        if (tree == null || (prefs.getInt("flags", 0) & flags) != flags) return false;
        for (UriPermission grant : resolver.getPersistedUriPermissions()) {
            if (tree.equals(grant.getUri()) && grant.isReadPermission()
                    && ((flags & WRITE) == 0 || grant.isWritePermission())) return true;
        }
        return false;
    }

    synchronized JSONObject run(String method, JSONObject params) throws Exception {
        if (!readable()) throw new SecurityException();
        switch (method) {
            case "files.list":
                return list(target(params.getString("folder"), true), params);
            case "files.read":
                return read(target(params.getString("file"), false), offset(params.get("offset")));
            case "files.write":
                if (!writable()) throw new SecurityException();
                return write(target(params.getString("folder"), true), params, offset(params.get("offset")));
            default:
                throw new UnsupportedOperationException();
        }
    }

    private static int offset(Object value) {
        if (!(value instanceof Integer || value instanceof Long)) throw new SecurityException();
        long n = ((Number) value).longValue();
        if (n < 0 || n > LIMIT) throw new SecurityException();
        return (int) n;
    }

    private Uri target(String id, boolean folder) {
        if (folder && "root".equals(id)) {
            if (shared != null) return Uri.fromFile(shared);
            return DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
        }
        Uri uri = handles.get(id);
        if (uri == null || folder != id.startsWith("d_")) throw new SecurityException();
        return uri;
    }

    private void remember(String id, Uri uri) {
        if (handles.size() >= 2048) handles.remove(handles.keySet().iterator().next());
        handles.put(id, uri);
    }

    private Cursor children(Uri parent) throws IOException {
        Uri uri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getDocumentId(parent));
        Cursor rows = resolver.query(uri, COLUMNS, null, null, null);
        if (rows == null) throw new IOException();
        return rows;
    }

    static boolean validName(String name) {
        if (name.isEmpty() || name.codePointCount(0, name.length()) > 255
                || ".".equals(name) || "..".equals(name)) return false;
        for (int i = 0; i < name.length(); i++) {
            char ch = name.charAt(i);
            if (ch == '/' || ch == '\\' || Character.isISOControl(ch)) return false;
        }
        return true;
    }

    private JSONObject list(Uri parent, JSONObject params) throws Exception {
        int start = 0;
        if (params.has("cursor")) {
            if (!params.getString("cursor").equals(cursorToken) || !parent.equals(cursorParent))
                throw new SecurityException();
            start = cursorRow;
        }
        cursorToken = null;
        JSONArray entries = new JSONArray();
        JSONObject result = new JSONObject().put("entries", entries);
        try (Cursor rows = shared == null ? children(parent)
                : storage.children(shared, new File(parent.getPath()), false, start)) {
            if (shared == null) rows.moveToPosition(start - 1);
            while (rows.moveToNext()) {
                if (entries.length() == 32) {
                    cursorParent = parent;
                    cursorRow = shared == null ? rows.getPosition() : rows.getInt(0);
                    cursorToken = UUID.randomUUID().toString();
                    result.put("cursor", cursorToken);
                    break;
                }
                String name = rows.getString(1);
                if (name == null || !validName(name) || rows.isNull(0)) continue;
                boolean dir = Document.MIME_TYPE_DIR.equals(rows.getString(2));
                String id = (dir ? "d_" : "f_") + UUID.randomUUID();
                remember(id, shared == null ? DocumentsContract.buildDocumentUriUsingTree(tree, rows.getString(0))
                        : Uri.fromFile(new File(parent.getPath(), name)));
                long size = rows.isNull(3) ? -1 : rows.getLong(3);
                entries.put(new JSONObject().put("id", id).put("name", name).put("folder", dir)
                        .put("size", size < 0 || size > 9007199254740991L ? -1 : size));
            }
        }
        return result;
    }

    private JSONObject read(Uri file, int offset) throws Exception {
        byte[] data = new byte[Math.min(CHUNK, LIMIT - offset)];
        int count = 0;
        boolean eof;
        try (InputStream stream = shared == null ? resolver.openInputStream(file)
                : storage.read(shared, new File(file.getPath()))) {
            if (stream == null) throw new IOException();
            for (int left = offset; left > 0;) {
                long skipped = stream.skip(left);
                if (skipped == 0) {
                    if (stream.read() < 0) throw new IOException();
                    skipped = 1;
                }
                left -= (int) skipped;
            }
            while (count < data.length) {
                int n = stream.read(data, count, data.length - count);
                if (n < 0) break;
                count += n;
            }
            eof = stream.read() == -1;
            if (!eof && offset + count == LIMIT) throw new SecurityException();
        }
        String chunk = android.util.Base64.encodeToString(data, 0, count, android.util.Base64.NO_WRAP);
        return new JSONObject().put("data", chunk).put("eof", eof);
    }

    private JSONObject write(Uri parent, JSONObject params, int offset) throws Exception {
        String name = params.getString("name");
        String encoded = params.getString("data");
        if (!validName(name) || encoded.length() > 32768 || !(params.get("final") instanceof Boolean))
            throw new SecurityException();
        boolean last = params.getBoolean("final");
        byte[] data;
        try { data = Base64.getDecoder().decode(encoded); }
        catch (IllegalArgumentException invalid) { throw new SecurityException(); }
        if ((!last && data.length == 0) || offset + data.length > LIMIT) throw new SecurityException();
        if (offset == 0) {
            discardUpload();
            File tmp = File.createTempFile("transfer", null, cache);
            staging = new RandomAccessFile(tmp, "rw");
            // Keep only an open descriptor so process death also discards partial uploads.
            if (!tmp.delete()) {
                discardUpload();
                throw new IOException();
            }
            uploadParent = parent;
            uploadName = name;
            uploadId = "f_" + UUID.randomUUID();
        }
        if (staging == null || !parent.equals(uploadParent) || !name.equals(uploadName)
                || staging.length() != offset) throw new SecurityException();
        try {
            staging.write(data);
            if (last) publish(parent, name);
            return new JSONObject().put("file", uploadId).put("offset", offset + data.length);
        } catch (Exception failure) {
            discardUpload();
            throw failure;
        }
    }

    private Uri createDocument(Uri parent, String name) throws Exception {
        try (Cursor rows = children(parent)) {
            while (rows.moveToNext()) {
                if (name.equals(rows.getString(1))) throw new SecurityException();
            }
        }
        Uri file = DocumentsContract.createDocument(resolver, parent, "application/octet-stream", name);
        if (file == null) throw new IOException();
        return file;
    }

    private void publish(Uri parent, String name) throws Exception {
        Uri file = shared == null ? createDocument(parent, name) : Uri.fromFile(new File(parent.getPath(), name));
        try (OutputStream out = shared == null ? resolver.openOutputStream(file, "w")
                : storage.create(shared, new File(parent.getPath()), name)) {
            if (out == null) throw new IOException();
            staging.seek(0);
            byte[] buffer = new byte[CHUNK];
            for (int n; (n = staging.read(buffer)) != -1;) out.write(buffer, 0, n);
        }
        remember(uploadId, file);
        discardUpload();
    }
}
