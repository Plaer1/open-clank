package dev.openclank.companion;

import android.content.Intent;
import android.os.RemoteException;
import android.speech.RecognitionService;
import android.speech.SpeechRecognizer;

/**
 * Android requires a recognition component for the assistant role even on API 31+.
 * Companion is not a system dictation provider. AssistantPanel delegates explicit
 * speech requests to Android's recognizer activity without holding microphone access.
 */
public final class AssistantSpeech extends RecognitionService {
    @Override protected void onStartListening(Intent request, Callback caller) {
        try { caller.error(SpeechRecognizer.ERROR_CLIENT); }
        catch (RemoteException disconnected) { /* Caller closed. */ }
    }
    @Override protected void onStopListening(Callback caller) {}
    @Override protected void onCancel(Callback caller) {}
}
