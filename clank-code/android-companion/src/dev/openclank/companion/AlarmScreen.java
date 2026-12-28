package dev.openclank.companion;

import android.app.Activity;
import android.os.Bundle;
import android.widget.Button;

public final class AlarmScreen extends Activity {
    private final Runnable check = new Runnable() {
        public void run() {
            if (!AlarmPlayer.active(getIntent().getStringExtra("alarm"))) finish();
            else getWindow().getDecorView().postDelayed(this,1000);
        }
    };
    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        setTurnScreenOn(getSharedPreferences("tools",MODE_PRIVATE).getBoolean("wake",true));
        Brand b = new Brand(this, PhoneConnection.get(this).client.appearance());
        b.window(this);
        Button stop = new Button(this);
        b.button(stop, Brand.GOLD);
        stop.setText("Companion alarm\nTap to stop");
        stop.setTextSize(24);
        stop.setOnClickListener(v -> {
            AlarmPlayer.stop(this,getIntent().getStringExtra("alarm"));
            finish();
        });
        setContentView(stop);
        check.run();
    }
    @Override protected void onDestroy() {
        getWindow().getDecorView().removeCallbacks(check);
        super.onDestroy();
    }
}
