package dev.openclank.companion;

import android.content.ComponentName;
import android.service.vr.VrListenerService;

/** Pause Buddy's presentation while an immersive VR activity has focus. */
public final class VrFocus extends VrListenerService {
    @Override public void onCurrentVrActivityChanged(ComponentName activity) {
        BuddyService.immersive(activity!=null);
    }
    @Override public void onDestroy() {
        BuddyService.immersive(false);
        super.onDestroy();
    }
}
