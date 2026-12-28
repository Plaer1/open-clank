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
    private Button send, mode;
    static final String QUESTION = "dev.openclank.companion.QUESTION";
    private boolean paired;
    private boolean question;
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
        if (!BuddyCapture.unlocked(this)) { finish(); return; }
        paired = client.confirmed() && DeviceClient.validOrigin(site);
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
        title.setText(paired ? "Explain this · " + client.account() + " · " + Uri.parse(site).getHost() : "Local review · Pair to ask Clank");
        title.setTypeface(brand.bold);
        title.setTextColor(brand.light ? brand.fg : brand.accent);
        root.addView(title);
        hint = new TextView(this);
        hint.setTypeface(brand.regular);
        hint.setTextColor(brand.fg);
        hint.setPadding(0,pad,0,pad);
        root.addView(hint);
        Intent intent = getIntent();
        boolean process = Intent.ACTION_PROCESS_TEXT.equals(intent.getAction());
        question = QUESTION.equals(intent.getAction()) && "text/plain".equals(intent.getType());
        if (question && paired) title.setText("Ask Clank · " + client.account() + " · " + Uri.parse(site).getHost());
        boolean share = question || Intent.ACTION_SEND.equals(intent.getAction()) || Intent.ACTION_VIEW.equals(intent.getAction());
        if ((process || share) && "text/plain".equals(intent.getType())) {
            CharSequence value = intent.getCharSequenceExtra(process ? Intent.EXTRA_PROCESS_TEXT : Intent.EXTRA_TEXT);
            if (value == null) { finish(); return; }
            hint.setText(question ? "Review your question. You send the draft from your signed-in browser."
                : "Review up to 2,000 characters. Select words or edit before sending.");
            text = new EditText(this);
            text.setGravity(Gravity.TOP);
            text.setTextColor(brand.fg);
            text.setText(value.toString());
            root.addView(text,new LinearLayout.LayoutParams(-1,0,1));
        } else {
            source = BuddyCapture.take(intent.getStringExtra("shot"));
            if (source == null && "dev.openclank.companion.SAMPLE".equals(intent.getAction())) {
            source = Bitmap.createBitmap(960, 480, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(source);
            canvas.drawColor(Color.WHITE);
            Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG);
            ink.setTextSize(54);
            canvas.drawText("Open Clank Companion", 80, 150, ink);
            canvas.drawText("Select a word or a phrase.", 80, 250, ink);
            canvas.drawText("The quick brown fox jumps.", 80, 350, ink);
        }
        if (source == null && share && intent.getType()!=null && intent.getType().startsWith("image/")) {
                Uri uri = intent.getData() != null ? intent.getData() : intent.getParcelableExtra(Intent.EXTRA_STREAM);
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
            mode = new Button(this);
            mode.setText("Select text · on this phone");
            brand.button(mode, Brand.SKY);
            mode.setOnClickListener(v -> switchMode());
            root.addView(mode);
            text = new EditText(this);
            text.setGravity(Gravity.TOP);
            text.setTextColor(brand.fg);
            text.setVisibility(View.GONE);
            root.addView(text,new LinearLayout.LayoutParams(-1,0,1));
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
        send.setText(region == null ? (paired ? (question ? "Review in browser" : "Explain text") : "Copy text") : (paired ? "Explain area" : "Read text"));
        if (!paired) {
            hint.setText(region == null ? "Select text to copy locally." : "Read the whole image or drag a box first. Nothing leaves this phone.");
            if (region!=null) send.setVisibility(View.GONE);
        }
        brand.button(send,Brand.GOLD);
        send.setFilterTouchesWhenObscured(true);
        text.setSaveEnabled(false);
        send.setOnClickListener(v -> confirm());
        actions.addView(send,new LinearLayout.LayoutParams(0,-2,1));
        root.addView(actions);
        setContentView(root);
    }

    // Skip status icons and the gesture bar only for an uncropped display-sized shot.
    private Bitmap contentImage() {
        WindowMetrics metrics=getWindowManager().getCurrentWindowMetrics();
        Rect bounds=metrics.getBounds();
        if (bounds.width()==source.getWidth() && bounds.height()==source.getHeight()) {
            Insets bars=metrics.getWindowInsets().getInsetsIgnoringVisibility(
                WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            int w=source.getWidth()-bars.left-bars.right, h=source.getHeight()-bars.top-bars.bottom;
            if (w>0 && h>0 && (w<source.getWidth() || h<source.getHeight()))
                return Bitmap.createBitmap(source,bars.left,bars.top,w,h);
        }
        return source.copy(Bitmap.Config.ARGB_8888,false);
    }

    private void switchMode() {
        if (text.getVisibility() == View.VISIBLE) {
            getSystemService(android.view.inputmethod.InputMethodManager.class)
                .hideSoftInputFromWindow(text.getWindowToken(),0);
            text.setVisibility(View.GONE);
            region.setVisibility(View.VISIBLE);
            mode.setText("Select text · on this phone");
            if (paired) send.setText("Explain area");
            else send.setVisibility(View.GONE);
            hint.setText("Drag a box or read text from the entire image.");
            return;
        }
        Bitmap part = region.crop();
        Bitmap input = part == null ? contentImage() : part;
        mode.setEnabled(false);
        send.setEnabled(false);
        hint.setText("Reading English text on this phone…");
        LocalOcr.worker.execute(() -> {
            String result;
            try { result = LocalOcr.read(getApplicationContext(), input); }
            catch (Exception | LinkageError e) { result = null; }
            finally { input.recycle(); }
            final String words = result;
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                mode.setEnabled(true);
                send.setEnabled(true);
                if (words == null || words.isBlank()) {
                    hint.setText(words == null ? "Could not start local OCR. Try the area tool." :
                        "No English text found. Try a tighter box or a clearer screenshot.");
                    return;
                }
                region.setVisibility(View.GONE);
                text.setVisibility(View.VISIBLE);
                text.setText(words);
                mode.setText("Back to image");
                send.setVisibility(View.VISIBLE);
                send.setText(paired ? "Explain text" : "Copy text");
                hint.setText(paired ? "Long-press to choose words. With no selection, all text is sent. No image is sent." :
                    "Long-press to choose words, or copy all text. Check for recognition errors first.");
            });
        });
    }

    private boolean ready() {
        return visible && BuddyCapture.unlocked(this) && binding.equals(client.binding())
            && site.equals(client.origin()) && client.confirmed();
    }

    private void confirm() {
        if (!BuddyCapture.unlocked(this)) { finish(); return; }
        boolean reading = text.getVisibility() == View.VISIBLE;
        int a = text.getSelectionStart(), b = text.getSelectionEnd();
        String words = !reading ? null : (a >= 0 && b >= 0 && a != b
            ? text.getText().subSequence(Math.min(a,b), Math.max(a,b)).toString()
            : text.getText().toString()).trim();
        if (!paired) {
            if (!reading) { switchMode(); return; }
            getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Selected text", words));
            hint.setText("Copied to clipboard.");
            return;
        }
        if (!ready()) { finish(); return; }
        if (words != null && (words.isEmpty() || words.length()>2000)) {
            hint.setText("Select 1 to 2,000 characters."); return;
        }
        Bitmap cropped = reading ? null : region.crop();
        if (words == null && cropped == null) { hint.setText("Drag a box around the area first."); return; }
        if (mode != null) mode.setEnabled(false);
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
                        startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse(site+(question ? path.replace("#phone-explain=", "#phone-question=") : path))).addCategory(Intent.CATEGORY_BROWSABLE));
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

    private void retry(String message) { hint.setText(message); send.setEnabled(true); if (mode != null) mode.setEnabled(true); }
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
