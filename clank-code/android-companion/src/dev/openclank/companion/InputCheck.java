package dev.openclank.companion;

import android.app.Activity;
import android.os.Bundle;
import android.view.*;
import android.widget.*;

/** Test only events delivered to this visible screen. Never store typed content. */
public final class InputCheck extends Activity {
    private TextView status;
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Brand b=new Brand(this,PhoneConnection.get(this).client.appearance());
        b.window(this);
        status=new TextView(this);
        status.setText("Input test\nMove your mouse or controller, or press a hardware key.\nBack exits.");
        status.setTextColor(b.fg);
        status.setTextSize(20);
        status.setTypeface(b.bold);
        status.setGravity(Gravity.CENTER);
        setContentView(status);
    }
    @Override public boolean onGenericMotionEvent(MotionEvent event) {
        InputDevice d=event.getDevice();
        if (d==null || !d.isExternal()) return super.onGenericMotionEvent(event);
        status.setText(d.getName()+"\nX "+event.getX()+"   Y "+event.getY()+"\nScroll "+event.getAxisValue(MotionEvent.AXIS_VSCROLL));
        return true;
    }
    @Override public boolean onKeyDown(int key,KeyEvent event) {
        if (key==KeyEvent.KEYCODE_BACK || event.getDevice()==null || !event.getDevice().isExternal())
            return super.onKeyDown(key,event);
        status.setText(event.getDevice().getName()+"\n"+(event.isPrintingKey()?"Printable key received":KeyEvent.keyCodeToString(key)));
        return true;
    }
}
