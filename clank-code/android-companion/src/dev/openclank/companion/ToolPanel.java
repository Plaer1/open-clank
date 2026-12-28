package dev.openclank.companion;

import android.app.*;
import android.content.*;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.Gravity;
import android.widget.*;

/** A local stopwatch that can float over other apps without overlay access. */
public final class ToolPanel extends Activity {
    private LinearLayout controls;
    private Chronometer watch;
    private long elapsed;
    private boolean running;
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Brand b=new Brand(this,PhoneConnection.get(this).client.appearance());
        b.window(this);
        LinearLayout body=new LinearLayout(this);
        body.setGravity(Gravity.CENTER);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setBackgroundColor(b.bg);
        watch=new Chronometer(this);
        watch.setTextSize(34);
        watch.setTypeface(b.bold);
        watch.setTextColor(b.light ? b.fg : b.accent);
        body.addView(watch,-2,-2);
        controls=new LinearLayout(this);
        body.addView(controls,-2,-2);
        Button toggle=button(b,"Pause",Brand.SKY);
        running=state==null || state.getBoolean("running");
        elapsed=state==null ? 0 : state.getLong("elapsed");
        watch.setBase(SystemClock.elapsedRealtime()-elapsed);
        if (running) watch.start(); else toggle.setText("Resume");
        toggle.setOnClickListener(v->{
            if (running) { watch.stop(); elapsed=SystemClock.elapsedRealtime()-watch.getBase(); }
            else { watch.setBase(SystemClock.elapsedRealtime()-elapsed); watch.start(); }
            running=!running;
            toggle.setText(running ? "Pause" : "Resume");
        });
        button(b,"Reset",b.panel).setOnClickListener(v->{ elapsed=0; watch.setBase(SystemClock.elapsedRealtime()); });
        button(b,"Float",Brand.LIME).setOnClickListener(v->{
            try { if (enterPictureInPictureMode(new PictureInPictureParams.Builder().build())) return; }
            catch (RuntimeException ignored) {}
            try { startActivity(new Intent("android.settings.PICTURE_IN_PICTURE_SETTINGS",android.net.Uri.parse("package:"+getPackageName()))); }
            catch (ActivityNotFoundException e) { Toast.makeText(this,"Picture-in-picture unavailable",Toast.LENGTH_LONG).show(); }
        });
        setContentView(body);
    }
    private Button button(Brand b,String label,int color) {
        Button btn=new Button(this); b.button(btn,color); btn.setText(label); controls.addView(btn); return btn;
    }
    @Override protected void onSaveInstanceState(Bundle out) {
        out.putBoolean("running",running);
        out.putLong("elapsed",running ? SystemClock.elapsedRealtime()-watch.getBase() : elapsed);
        super.onSaveInstanceState(out);
    }
    @Override public void onPictureInPictureModeChanged(boolean pip,android.content.res.Configuration c) {
        super.onPictureInPictureModeChanged(pip,c);
        controls.setVisibility(pip ? 8 : 0);
    }
}
