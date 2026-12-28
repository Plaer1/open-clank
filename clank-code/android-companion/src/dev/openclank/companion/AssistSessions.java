package dev.openclank.companion;

import android.app.assist.AssistStructure;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.Bundle;
import android.service.voice.*;
import android.view.*;
import android.widget.*;

/** Android supplies context only on invocation. Nothing leaves until review. */
public final class AssistSessions extends VoiceInteractionSessionService {
    @Override public VoiceInteractionSession onNewSession(Bundle args) {
        return new Session();
    }

    private final class Session extends VoiceInteractionSession {
        private Bitmap shot;
        private String selection;
        private Button picture, words;
        private boolean shown;

        Session() { super(AssistSessions.this); }

        @Override public void onShow(Bundle args, int flags) {
            super.onShow(args, flags);
            if (!BuddyCapture.unlocked(getContext())) { hide(); return; }
            shown = true;
            refresh();
        }

        @Override public View onCreateContentView() {
            Brand b = new Brand(getContext(), PhoneConnection.get(getContext()).client.appearance());
            LinearLayout panel = new LinearLayout(getContext());
            panel.setOrientation(LinearLayout.VERTICAL);
            panel.setGravity(Gravity.BOTTOM);
            panel.setPadding(b.dp(14),b.dp(24),b.dp(14),b.dp(42));
            panel.setBackgroundColor(0x88000000);
            panel.setOnClickListener(v -> hide());
            add(panel,b,"New chat",Brand.SKY,() -> {
                if (shown) BuddyService.newChat(getContext());
                hide();
            });
            picture = add(panel,b,"Select screenshot or text",Brand.SKY,() -> {
                if (shot != null) launch(BuddyCapture.review(getContext(),shot.copy(Bitmap.Config.ARGB_8888,false)));
            });
            words = add(panel,b,"Review selected words",Brand.LIME,() -> {
                if (selection != null) launch(new Intent(getContext(),ExplainActivity.class)
                    .setAction(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT,selection));
            });
            add(panel,b,"Ask Clank · type or speak",Brand.GOLD,() ->
                launch(new Intent(getContext(),AssistantPanel.class)));
            add(panel,b,"Open Companion",b.panel,() -> launch(new Intent(getContext(),MainActivity.class)));
            refresh();
            return panel;
        }

        private void launch(Intent intent) {
            if (shown && BuddyCapture.unlocked(getContext())) {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try { getContext().startActivity(intent); }
                catch (RuntimeException e) { Toast.makeText(getContext(),"Open Companion to continue.",Toast.LENGTH_LONG).show(); }
            }
            hide();
        }
        private Button add(LinearLayout panel, Brand b, String label, int color, Runnable run) {
            Button button = new Button(getContext());
            button.setText(label);
            b.button(button,color);
            button.setOnClickListener(v -> run.run());
            panel.addView(button,-1,-2);
            return button;
        }
        private void refresh() {
            if (picture == null) return;
            picture.setVisibility(shot == null ? View.GONE : View.VISIBLE);
            words.setVisibility(selection == null ? View.GONE : View.VISIBLE);
        }
        @Override public void onHandleScreenshot(Bitmap image) {
            if (shown) { shot = image; refresh(); }
        }
        @Override public void onHandleAssist(AssistState state) {
            if (!shown || !state.isFocused()) return;
            AssistStructure tree = state.getAssistStructure();
            if (tree == null) return;
            for (int i=0; i<tree.getWindowNodeCount() && selection==null; i++)
                read(tree.getWindowNodeAt(i).getRootViewNode(),0);
            refresh();
        }
        private void read(AssistStructure.ViewNode node, int depth) {
            if (depth > 48 || node.isAssistBlocked() || node.getVisibility()!=View.VISIBLE) return;
            int a=node.getTextSelectionStart(), z=node.getTextSelectionEnd();
            CharSequence text=node.getText();
            if (node.getInputType()==0 && text!=null && a>=0 && z>a && z<=text.length()) {
                selection=text.subSequence(a,z).toString();
                return;
            }
            for (int i=0; i<node.getChildCount() && selection==null; i++) read(node.getChildAt(i),depth+1);
        }
        @Override public void onHide() {
            shown=false;
            shot=null;
            selection=null;
            refresh();
            super.onHide();
        }
    }
}
