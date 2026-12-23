package dev.openclank.companion;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;
import java.util.TreeSet;
import javax.net.ssl.HttpsURLConnection;

import static java.nio.charset.StandardCharsets.UTF_8;

/** One binding. Run network and key operations serially on the activity's worker. */
final class DeviceClient {
    interface Handler {
        JSONObject run(String method, JSONObject params) throws Exception;
    }

    static final class HttpError extends IOException {
        final int status;
        HttpError(int status) {
            super("Device request failed (HTTP " + status + ")");
            this.status = status;
        }
    }

    private static final String KEY = "openclank.device.v1";
    static final String[] ALARMS = {"alarms.list", "alarms.get", "alarms.create", "alarms.update",
            "alarms.enable", "alarms.disable", "alarms.delete"};
    private static final int LIMIT = 128 * 1024;
    private final SharedPreferences prefs;
    private final Handler handler;
    private volatile boolean foreground;
    private volatile HttpsURLConnection waiting;
    private volatile Runnable appearanceListener;
    private long nextAppearance;
    private String[] capabilities;
    private String session;
    private long sessionPolicy, expires, cursor;
    private JSONObject reply;

    DeviceClient(Context context, String[] capabilities, Handler handler) {
        prefs = context.getSharedPreferences(KEY, Context.MODE_PRIVATE);
        this.handler = handler;
        setCapabilities(capabilities);
    }

    static boolean validOrigin(String origin) {
        return origin != null && origin.length() <= 261 &&
                origin.matches("https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)*openclank\\.dev");
    }

    String origin() { return prefs.getString("origin", ""); }
    String binding() { return prefs.getString("binding", ""); }
    String account() { return prefs.getString("account", ""); }
    boolean confirmed() { return prefs.getBoolean("confirmed", false) && !prefs.contains("pending"); }
    boolean waitingForHost() { return prefs.getBoolean("phoneApproved", false); }
    boolean expiredPair() { return prefs.getBoolean("expiredPair", false); }
    private long policy() { return prefs.getLong("policy", 2); }

    void setAppearanceListener(Runnable listener) { appearanceListener = listener; }

    JSONObject appearance() {
        if (!confirmed()) return new JSONObject();
        try { return new JSONObject(prefs.getString("appearance." + binding(), "{}")); }
        catch (org.json.JSONException invalid) { return new JSONObject(); }
    }

    private void notifyAppearance() {
        Runnable listener = appearanceListener;
        if (listener != null) listener.run();
    }

    private void refreshAppearance() {
        if (!foreground) return;
        nextAppearance = SystemClock.elapsedRealtime() + 60000;
        String owner = binding();
        String key = "appearance." + owner;
        try {
            JSONObject response = request("appearance", new JSONObject());
            JSONObject theme = new JSONObject(response, new String[]{
                    "name", "pattern", "effectColor", "effectIntensity", "effectSize"});
            JSONObject colors = response.optJSONObject("colors");
            if (colors != null) theme.put("colors", new JSONObject(colors,
                    new String[]{"bg", "fg", "panel", "border", "red"}));
            String value = theme.toString();
            if (!foreground || !owner.equals(binding()) || value.equals(prefs.getString(key, "{}"))) return;
            save(prefs.edit().putString(key, value));
        } catch (Exception unavailable) {
            // Older servers lack this optional route. Preserve this binding's last appearance.
            return;
        }
        notifyAppearance();
    }

    JSONObject pending() {
        String data = prefs.getString("pending", null);
        if (data == null) return null;
        try { return new JSONObject(data); }
        catch (org.json.JSONException invalid) { throw new IllegalStateException("Invalid pairing"); }
    }

    void setForeground(boolean value) {
        foreground = value;
        if (!value) interruptWait();
    }

    private void interruptWait() {
        HttpsURLConnection connection = waiting;
        if (connection != null) new Thread(connection::disconnect).start();
    }

    synchronized void setCapabilities(String[] methods) {
        TreeSet<String> allowed = new TreeSet<>(Arrays.asList(methods));
        TreeSet<String> supported = new TreeSet<>(Arrays.asList("settings.open", "terminal.open", "linux.open", "phone.diagnostics",
                "files.list", "files.read", "files.write", "phone.status", "timer.open"));
        if (allowed.contains("alarms.list")) supported.addAll(Arrays.asList(ALARMS));
        if (!supported.containsAll(allowed))
            throw new IllegalArgumentException("Unsupported companion method");
        capabilities = allowed.toArray(new String[0]);
        String caps = new JSONArray(allowed).toString();
        if (!binding().isEmpty() && !caps.equals(prefs.getString("caps", ""))) {
            save(prefs.edit().putString("caps", caps).putLong("policy", policy() + 1));
            interruptWait();
        }
    }

    private static void save(SharedPreferences.Editor edit) {
        if (!edit.commit()) throw new IllegalStateException("Cannot save device state");
    }

    private static KeyStore keys() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        return store;
    }

    JSONObject claim(String site, String code) throws Exception {
        if (!validOrigin(site) || !code.matches("[A-HJ-NP-Z2-9]{10}")) throw new IllegalArgumentException();
        if (!binding().isEmpty()) throw new IllegalStateException("Already linked");
        requireForeground();
        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC", "AndroidKeyStore");
        generator.initialize(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256).build());
        generator.generateKeyPair();
        JSONObject data = post(site, "claim", new JSONObject().put("code", code)
                .put("label", "Open Clank Companion").put("platform", "android-companion"));
        if (!data.getString("challenge").matches("[0-9]{6}") ||
                !data.getString("binding").matches("[a-zA-Z0-9_-]{1,256}") ||
                data.getLong("expires") <= System.currentTimeMillis()) throw new IOException("Invalid pairing");
        synchronized (this) {
            save(prefs.edit().putString("origin", site).putString("binding", data.getString("binding"))
                    .putString("account", data.getString("account")).putString("pending", data.toString())
                    .putString("caps", new JSONArray(Arrays.asList(capabilities)).toString()));
        }
        return data;
    }

    void confirm() throws Exception {
        JSONObject claim = pending();
        if (claim == null || claim.getLong("expires") <= System.currentTimeMillis()) {
            expirePair();
            throw new HttpError(410);
        }
        post(origin(), "confirm", new JSONObject().put("binding", binding())
                .put("challenge", claim.getString("challenge")));
        save(prefs.edit().putBoolean("phoneApproved", true));
    }

    private synchronized void expirePair() {
        save(prefs.edit().putBoolean("expiredPair",true).remove("phoneApproved").remove("confirmed").remove("pending"));
        session = null;
    }

    boolean hello() throws Exception {
        if (!confirmed() && !waitingForHost()) return false;
        long revision;
        boolean alarms;
        JSONArray caps;
        synchronized (this) {
            revision = policy();
            alarms = Arrays.asList(capabilities).contains("alarms.list");
            caps = new JSONArray(Arrays.asList(capabilities));
        }
        JSONObject response;
        try {
            response = post(origin(), "hello", new JSONObject().put("binding", binding())
                    .put("policy", revision).put("browser", false).put("alarms", alarms)
                    .put("capabilities", caps));
        } catch (HttpError error) {
            if (error.status == 409 && waitingForHost()) return false;
            if (error.status == 410) expirePair();
            throw error;
        }
        synchronized (this) {
            expires = response.getLong("expires");
            session = response.getString("session");
            sessionPolicy = revision;
            if (waitingForHost()) save(prefs.edit().putBoolean("confirmed",true).remove("pending").remove("phoneApproved"));
        }
        if (revision == policy()) refreshAppearance();
        return revision == policy();
    }

    void revoke() throws Exception {
        if (!hello()) throw new IOException("Pairing incomplete");
        request("revoke", new JSONObject());
        forget();
    }

    synchronized void forget() throws Exception {
        boolean hadAppearance = appearance().length() > 0;
        keys().deleteEntry(KEY);
        save(prefs.edit().clear());
        session = null;
        reply = null;
        cursor = 0;
        if (hadAppearance) notifyAppearance();
    }

    private JSONObject request(String path, JSONObject body) throws Exception {
        return post(origin(), path, body.put("binding", binding()).put("session", session));
    }

    // User-confirmed selections and live sharing both require the existing signed binding.
    JSONObject capture(String operation, String image) throws Exception {
        if (!Arrays.asList("frame", "explain", "selection", "stop").contains(operation) ||
                image == null || image.length() > LIMIT || operation.equals("stop") != image.isEmpty())
            throw new IllegalArgumentException("Invalid capture");
        JSONObject body = new JSONObject().put("operation", operation).put("image", image);
        String site;
        synchronized (this) {
            if (session == null || expires <= System.currentTimeMillis() ||
                    sessionPolicy != policy() || !confirmed()) throw new IOException("Reconnect to share");
            site = origin();
            body.put("binding", binding()).put("session", session);
        }
        return post(site, "capture", body);
    }

    void poll() throws Exception {
        requireForeground();
        if (session == null || expires <= System.currentTimeMillis() + 60000 || sessionPolicy != policy()) {
            if (!hello()) throw new HttpError(409);
        } else if (SystemClock.elapsedRealtime() >= nextAppearance) refreshAppearance();
        if (prefs.contains("outstanding")) reconcile();
        if (sessionPolicy != policy()) return;
        try {
            pollSession();
        } catch (HttpError error) {
            // A host restart or another foreground handoff can invalidate the session.
            // Reconnect once and let the next poll reconcile outstanding work.
            if (error.status != 401) throw error;
            session = null;
            if (!hello()) throw new HttpError(409);
        }
    }

    private void pollSession() throws Exception {
        JSONObject batch = request("pull", new JSONObject());
        JSONArray commands = batch.getJSONArray("requests");
        if (commands.length() == 0) {
            cursor = request("events", new JSONObject().put("cursor", cursor)).getLong("cursor");
            return;
        }
        JSONObject command = commands.getJSONObject(0);
        String id = command.getString("id");
        String method = command.getString("method");
        long deadline = command.getLong("deadline");
        JSONArray cancelled = batch.getJSONArray("cancelled");
        for (int i = 0; i < cancelled.length(); i++) if (id.equals(cancelled.getString(i))) return;
        if (!binding().equals(command.getString("binding")) || command.getInt("v") != 1 ||
                !id.matches("[a-zA-Z0-9_-]{1,256}") || command.getLong("policy") != sessionPolicy ||
                deadline <= System.currentTimeMillis() || deadline > System.currentTimeMillis() + 180000)
            throw new IOException("Invalid command");

        // Pull reserves the command. Record before acknowledging so a crash cannot repeat an effect.
        SharedPreferences.Editor edit = prefs.edit();
        for (String name : prefs.getAll().keySet()) {
            if (name.startsWith("seen.") && prefs.getLong(name, 0) < System.currentTimeMillis())
                edit.remove(name);
        }
        boolean duplicate = prefs.contains("seen." + id);
        save(edit.putLong("seen." + id, deadline + 60000).putString("outstanding", id)
                .putLong("deadline", deadline).putLong("revision", sessionPolicy));
        reply = new JSONObject().put("id", id).put("state", "unknown_outcome");
        if (!duplicate && sessionPolicy == policy()) {
            request("result", new JSONObject().put("id", id).put("state", "running"));
            try {
                requireForeground();
                if (deadline <= System.currentTimeMillis() || sessionPolicy != policy()) return;
                if (!supports(method)) throw new SecurityException();
                JSONObject result = handler.run(method, command.getJSONObject("params"));
                if (result != null) reply.put("state", "succeeded").put("result", result);
            } catch (SecurityException | UnsupportedOperationException denied) {
                reply.put("state", "failed").put("error", new JSONObject()
                        .put("code", denied instanceof SecurityException ? "denied" : "unsupported")
                        .put("message", "Action unavailable").put("retryable", false));
            } catch (Exception uncertain) {
                // A native action may already have happened. Never retry it or expose exception text.
            }
        }
        finish();
    }

    private synchronized boolean supports(String method) {
        return policy() == sessionPolicy && Arrays.asList(capabilities).contains(method);
    }

    private void reconcile() throws Exception {
        String id = prefs.getString("outstanding", "");
        if (current()) {
            String state = request("status", new JSONObject().put("id", id)).getString("state");
            if (state.equals("accepted") || state.equals("running")) {
                if (reply == null) reply = new JSONObject().put("id", id).put("state", "unknown_outcome");
                finish();
                return;
            }
        }
        clearOutstanding();
    }

    private boolean current() {
        return prefs.getLong("deadline", 0) > System.currentTimeMillis() &&
                prefs.getLong("revision", 0) == sessionPolicy && sessionPolicy == policy();
    }

    private void finish() throws Exception {
        if (current()) request("result", new JSONObject(reply.toString()));
        clearOutstanding();
    }

    private void clearOutstanding() {
        reply = null;
        save(prefs.edit().remove("outstanding").remove("deadline").remove("revision"));
    }

    private void requireForeground() throws IOException {
        if (!foreground) throw new IOException("Open the companion");
    }

    private static String encode(byte[] bytes) {
        return Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    private JSONObject post(String site, String operation, JSONObject body) throws Exception {
        // Opening Clock or Settings pauses us. Only finish accepted actions or deliver visible projection.
        boolean requiresActivity = !operation.equals("capture") &&
                !(operation.equals("result") && !"running".equals(body.optString("state")));
        if (requiresActivity) requireForeground();
        if (!validOrigin(site)) throw new IOException("Invalid site");
        String path = "/api/devices/v1/" + operation;
        byte[] payload = body.toString().getBytes(UTF_8);
        if (payload.length > LIMIT) throw new IOException("Request too large");
        StringBuilder hash = new StringBuilder();
        for (byte b : MessageDigest.getInstance("SHA-256").digest(payload)) {
            hash.append(Character.forDigit((b & 255) >>> 4, 16)).append(Character.forDigit(b & 15, 16));
        }
        byte[] random = new byte[16];
        new SecureRandom().nextBytes(random);
        String nonce = encode(random);
        String time = Long.toString(System.currentTimeMillis());
        String proof = "gribble-v1\nPOST\n" + site + "\n" + path + "\n" + time + "\n" + nonce + "\n" + hash;
        KeyStore store = keys();
        Signature signature = Signature.getInstance("SHA256withECDSA");
        signature.initSign((PrivateKey) store.getKey(KEY, null));
        signature.update(proof.getBytes(UTF_8));

        HttpsURLConnection connection = (HttpsURLConnection) new URL(site + path).openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(operation.equals("events") ? 35000 : 15000);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(payload.length);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setRequestProperty("X-Gribble-Key", encode(store.getCertificate(KEY).getPublicKey().getEncoded()));
            connection.setRequestProperty("X-Gribble-Time", time);
            connection.setRequestProperty("X-Gribble-Nonce", nonce);
            connection.setRequestProperty("X-Gribble-Signature", encode(signature.sign()));
            if (operation.equals("events")) {
                waiting = connection;
                if (sessionPolicy != policy()) throw new IOException("Permissions changed");
            }
            if (requiresActivity) requireForeground();
            try (OutputStream out = connection.getOutputStream()) { out.write(payload); }
            int status = connection.getResponseCode();
            if (status != 200) throw new HttpError(status);
            try (InputStream in = connection.getInputStream()) {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] buffer = new byte[4096];
                int length;
                while ((length = in.read(buffer)) != -1) {
                    if (bytes.size() + length > LIMIT) throw new IOException("Response too large");
                    bytes.write(buffer, 0, length);
                }
                return new JSONObject(bytes.toString("UTF-8"));
            }
        } finally {
            if (waiting == connection) waiting = null;
            connection.disconnect();
        }
    }
}
