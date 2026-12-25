package dev.openclank.companion;

import android.app.Activity;
import android.content.*;
import android.graphics.*;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.widget.*;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InterruptedIOException;

/** The only route to upload is the confirmation button in this local review. */
public final class ExplainActivity extends Activity {
    private PhoneConnection.Link link;
    private DeviceClient client;
    private String binding, site;
    private Bitmap source;
    private RegionView region;
    private EditText text;
    private Button send;
    private TextView hint;
    private volatile boolean visible;
    private int lease = -1;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setResult(RESULT_CANCELED);
        link = PhoneConnection.get(this);
        client = link.client;
        binding = client.binding();
        site = client.origin();
        if (!client.confirmed() || !DeviceClient.validOrigin(site) || !BuddyCapture.unlocked(this)) {
            Toast.makeText(this,client.expiredPair() ? "Pairing expired. Open Companion and pair again."
                : client.waitingForHost() ? "Confirm pairing in Open Clank Settings, then open Companion."
                : "Unlock and pair Companion first.",Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        Brand brand = new Brand(this, client.appearance());
        brand.window(this);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(brand.bg);
        int pad = brand.dp(12);
        root.setOnApplyWindowInsetsListener((v,insets) -> {
            Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            v.setPadding(i.left+pad,i.top+pad,i.right+pad,i.bottom+pad);
            return insets;
        });
        TextView title = new TextView(this);
        title.setText("Explain this · " + client.account() + " · " + Uri.parse(site).getHost());
        title.setTypeface(brand.bold);
        title.setTextColor(brand.accent);
        root.addView(title);
        hint = new TextView(this);
        hint.setTypeface(brand.regular);
        hint.setTextColor(brand.fg);
        hint.setPadding(0,pad,0,pad);
        root.addView(hint);
        Intent intent = getIntent();
        boolean process = Intent.ACTION_PROCESS_TEXT.equals(intent.getAction());
        boolean share = Intent.ACTION_SEND.equals(intent.getAction());
        boolean assist = Intent.ACTION_ASSIST.equals(intent.getAction());
        if (assist || ((process || share) && "text/plain".equals(intent.getType()))) {
            CharSequence value = assist ? "" : intent.getCharSequenceExtra(process ? Intent.EXTRA_PROCESS_TEXT : Intent.EXTRA_TEXT);
            if (value == null) { finish(); return; }
            hint.setText("Review up to 2,000 characters. Only this text will be sent.");
            text = new EditText(this);
            text.setGravity(Gravity.TOP);
            text.setTextColor(brand.fg);
            if (assist) {
                hint.setText("Enter up to 2,000 characters. Tap Explain text to send them to your paired host.");
                text.setHint("What would you like explained?");
                text.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(2000)});
            }
            text.setText(value.toString());
            root.addView(text,new LinearLayout.LayoutParams(-1,0,1));
        } else {
            source = BuddyCapture.take(intent.getStringExtra("shot"));
            if (source == null && share && intent.getType()!=null && intent.getType().startsWith("image/")) {
                Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                try {
                    if (uri != null && "content".equals(uri.getScheme()) &&
                        checkUriPermission(uri,android.os.Process.myPid(),android.os.Process.myUid(),Intent.FLAG_GRANT_READ_URI_PERMISSION)==0) {
                        source = ImageDecoder.decodeBitmap(ImageDecoder.createSource(getContentResolver(),uri),(decoder,info,s) -> {
                            int w=info.getSize().getWidth(), h=info.getSize().getHeight();
                            if ((long)w*h>32000000) throw new IllegalArgumentException();
                            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                            double scale = Math.min(1,2560.0/Math.max(w,h));
                            decoder.setTargetSize(Math.max(1,(int)(w*scale)),Math.max(1,(int)(h*scale)));
                        });
                    }
                } catch (IOException | RuntimeException ignored) {}
            }
            if (source == null) {
                Toast.makeText(this,"Could not open screenshot. Share a fresh screenshot.",Toast.LENGTH_LONG).show();
                finish();
                return;
            }
            hint.setText("Drag to select. Move the box or resize its corners. Only the selected area will be sent.");
            region = new RegionView(this,source);
            root.addView(region,new LinearLayout.LayoutParams(-1,0,1));
        }
        LinearLayout actions = new LinearLayout(this);
        Button cancel = new Button(this);
        cancel.setText("Cancel");
        brand.button(cancel,Brand.SKY);
        cancel.setOnClickListener(v -> finish());
        actions.addView(cancel);
        send = new Button(this);
        send.setText(region == null ? "Explain text" : "Explain area");
        brand.button(send,Brand.GOLD);
        send.setFilterTouchesWhenObscured(true);
        send.setOnClickListener(v -> confirm());
        actions.addView(send,new LinearLayout.LayoutParams(0,-2,1));
        root.addView(actions);
        setContentView(root);
    }

    private boolean ready() {
        return visible && BuddyCapture.unlocked(this) && binding.equals(client.binding())
            && site.equals(client.origin()) && client.confirmed();
    }

    private void confirm() {
        if (!ready()) { finish(); return; }
        String words = text == null ? null : text.getText().toString().trim();
        if (words != null && (words.isEmpty() || words.length()>2000)) {
            hint.setText("Select 1 to 2,000 characters."); return;
        }
        Bitmap cropped = region == null ? null : region.crop();
        if (words == null && cropped == null) { hint.setText("Drag a box around the area first."); return; }
        send.setEnabled(false);
        hint.setText("Sending selection…");
        lease = ++link.generation;
        client.setForeground(false);
        client.setForeground(true);
        int ticket = lease;
        PhoneConnection.network.execute(() -> {
            String stage = "Preparing selection";
            try {
                String data = cropped == null ? words : encode(cropped);
                stage = "Connecting to Companion host";
                if (!ready() || link.generation != ticket) throw new InterruptedIOException();
                if (!client.hello()) throw new DeviceClient.HttpError(409);
                if (!ready() || link.generation != ticket) throw new InterruptedIOException();
                stage = "Uploading selection";
                String path = client.capture(cropped == null ? "selection" : "explain",data).getString("path");
                stage = "Checking browser link";
                if (!path.matches("/#phone-explain=[A-Za-z0-9_-]{43}")) throw new IOException();
                runOnUiThread(() -> {
                    if (!ready() || lease != ticket) return;
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(site+path)).addCategory(Intent.CATEGORY_BROWSABLE));
                        finish();
                    } catch (ActivityNotFoundException e) { retry("No browser available. Install a browser and sign in first."); }
                });
            } catch (Exception e) {
                String problem = stage + " · " + failure(e, cropped == null);
                runOnUiThread(() -> { if (lease == ticket) retry(problem); });
            } finally { if (cropped != null) cropped.recycle(); }
        });
    }

    private static String failure(Exception e, boolean text) {
        if (e instanceof DeviceClient.HttpError http) return switch (http.status) {
            case 401 -> "Device session expired. Check the phone clock and retry.";
            case 403 -> "Host denied this pairing. Check the signed-in account and device access.";
            case 409 -> "Check pairing confirmation and permission changes in Companion.";
            case 410 -> "Pairing expired. Open Companion, forget this connection and confirm a fresh code on both screens.";
            case 413 -> "Selection too large. Choose a smaller area.";
            case 422 -> text ? "Host rejected text. Check the host version and the 2,000-character limit."
                : "Host rejected the request. Check phone grants and try a smaller crop.";
            case 429 -> "Host busy or rate limit reached. Wait a minute and retry.";
            default -> "Host returned HTTP " + http.status + ". Check the paired server.";
        };
        if (e instanceof java.net.SocketTimeoutException) return "Host timed out. Retry when connected.";
        if (e instanceof InterruptedIOException) return "Phone locked or connection changed. Reopen Companion.";
        if (e instanceof javax.net.ssl.SSLException) return "Could not verify the host’s HTTPS connection.";
        if (e instanceof java.net.UnknownHostException) return "Host address could not be resolved. Check your network.";
        if (e instanceof java.security.GeneralSecurityException) return "Phone signing key unavailable. Open Companion and check pairing.";
        return e instanceof org.json.JSONException ? "Invalid host response. Check the host version."
            : "Check the selected area and connection to the paired host.";
    }

    private static String encode(Bitmap original) throws IOException {
        int w=original.getWidth(), h=original.getHeight();
        double scale=Math.min(1,2000.0/Math.max(w,h));
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        for (int i=0;i<12;i++,scale*=0.8) {
            Bitmap image=Bitmap.createScaledBitmap(original,Math.max(1,(int)(w*scale)),Math.max(1,(int)(h*scale)),true);
            bytes.reset();
            boolean ok=image.compress(Bitmap.CompressFormat.JPEG,88,bytes);
            if (image != original) image.recycle();
            if (ok && bytes.size()<=88*1024) return android.util.Base64.encodeToString(bytes.toByteArray(),android.util.Base64.NO_WRAP);
        }
        throw new IOException();
    }

    private void retry(String message) { hint.setText(message); send.setEnabled(true); }
    @Override protected void onResume() { super.onResume(); visible=true; }
    @Override protected void onPause() {
        visible=false;
        if (lease != -1) {
            if (lease == link.generation && link.interactive == null) link.pause();
            lease=-1;
            retry("Review your selection before sending again.");
        }
        super.onPause();
    }
    @Override protected void onDestroy() {
        if (source != null) source.recycle();
        super.onDestroy();
    }
}
