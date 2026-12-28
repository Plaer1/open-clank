package dev.openclank.companion;

import android.app.Activity;
import android.content.*;
import android.os.*;
import android.speech.RecognizerIntent;
import android.view.*;
import android.widget.*;
import java.util.ArrayList;

public final class AssistantPanel extends Activity {
    private EditText question;
    private LinearLayout panel;
    private Brand brand;
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (!BuddyCapture.unlocked(this)) { finish(); return; }
        brand = new Brand(this,PhoneConnection.get(this).client.appearance());
        brand.window(this);
        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackgroundColor(brand.bg);
        panel.setPadding(brand.dp(18),brand.dp(56),brand.dp(18),brand.dp(48));
        question = new EditText(this);
        question.setHint("Ask Clank");
        question.setSaveEnabled(false);
        // Typed assistant feature credit: @quackadoodlegpt (PR #18). Keep questions distinct from quoted selections.
        question.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(2000)});
        question.setTextColor(brand.fg);
        question.setHintTextColor(brand.fg);
        question.setTypeface(brand.regular);
        question.setMinLines(3);
        panel.addView(question);
        action("Speak · Android dictation",Brand.SKY,() -> {
            try {
                startActivityForResult(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE,true),42);
            } catch (ActivityNotFoundException e) { question.setError("Dictation unavailable. Type instead."); }
        });
        action(PhoneConnection.get(this).client.confirmed() ? "Review question" : "Review locally · pair to ask",Brand.GOLD,() -> {
            if (question.getText().toString().isBlank()) { question.setError("Type or speak a question first."); return; }
            startActivity(new Intent(this,ExplainActivity.class).setAction(ExplainActivity.QUESTION)
                .setType("text/plain").putExtra(Intent.EXTRA_TEXT,question.getText().toString()));
        });
        action("Explain this screen",Brand.LIME,() -> {
            if (!BuddyCapture.requireAccess(this)) return;
            finish();
            new Handler(getMainLooper()).postDelayed(() -> BuddyCapture.request(getApplicationContext()),450);
        });
        action("Open Companion",brand.panel,() -> startActivity(new Intent(this,MainActivity.class)));
        ScrollView scroll = new ScrollView(this);
        scroll.addView(panel);
        scroll.setBackgroundColor(brand.bg);
        setContentView(scroll);
    }
    private void action(String label, int color, Runnable run) {
        Button b = new Button(this);
        brand.button(b,color);
        b.setText(label);
        b.setOnClickListener(v -> run.run());
        panel.addView(b,-1,-2);
    }
    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if (request==42 && result==RESULT_OK && data!=null) {
            ArrayList<String> words=data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (words!=null && !words.isEmpty()) question.setText(words.get(0));
        }
    }
}
