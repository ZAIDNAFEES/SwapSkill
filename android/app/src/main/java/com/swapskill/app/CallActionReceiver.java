package com.swapskill.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Handles incoming call notification action intents (Accept & Decline).
 * Operates reliably even if the app process was killed or in background.
 */
public class CallActionReceiver extends BroadcastReceiver {

    public static final String ACTION_DECLINE = "com.swapskill.app.ACTION_DECLINE";
    public static final String ACTION_ACCEPT = "com.swapskill.app.ACTION_ACCEPT";
    private static final String TAG = "CallActionReceiver";
    private static final long RECEIVER_TIMEOUT_MS = 8500L;
    private static final ExecutorService CALL_ACTION_EXECUTOR = Executors.newCachedThreadPool();

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        final Context appCtx = context.getApplicationContext() != null ? context.getApplicationContext() : context;
        String action = intent.getAction();

        if (ACTION_ACCEPT.equals(action)) {
            String callId = intent.getStringExtra("callId");
            if (!IncomingCallManager.isValidCallId(callId)) {
                Log.w(TAG, "[CALL_ACTION] Ignoring ACTION_ACCEPT with missing or invalid callId");
                return;
            }
            if (IncomingCallManager.getInstance(appCtx).isCallTerminated(callId)) {
                Log.i(TAG, "[CALL_ACTION] Ignoring ACTION_ACCEPT for terminated callId=" + callId);
                IncomingCallManager.getInstance(appCtx).stopIncomingCall(appCtx, callId, true);
                return;
            }
            String sessionId = intent.getStringExtra("sessionId");
            String callerId = intent.getStringExtra("callerId");
            String callerName = intent.getStringExtra("callerName");
            String callerPhoto = intent.getStringExtra("callerPhoto");
            String callType = intent.getStringExtra("callType");
            String skillName = intent.getStringExtra("skillName");
            String conversationId = intent.getStringExtra("conversationId");

            Log.i(TAG, "[CALL_ACTION] Call accepted by user via notification action: callId=" + callId + " partner=" + callerName);
            final PendingResult pendingResult = goAsync();
            final CountDownLatch latch = new CountDownLatch(1);
            IncomingCallManager.getInstance(appCtx).acceptCall(
                    appCtx,
                    callId,
                    sessionId,
                    callerId,
                    callerName,
                    callerPhoto,
                    callType,
                    skillName,
                    conversationId,
                    latch::countDown
            );
            awaitCompletionWithinBudget(pendingResult, latch, "accept");
        } else if (ACTION_DECLINE.equals(action)) {
            String callId = intent.getStringExtra("callId");
            if (!IncomingCallManager.isValidCallId(callId)) {
                Log.w(TAG, "[CALL_ACTION] Ignoring ACTION_DECLINE with missing or invalid callId");
                return;
            }
            String sessionId = intent.getStringExtra("sessionId");
            Log.i(TAG, "[CALL_ACTION] Call declined by user via notification action: callId=" + callId);

            final PendingResult pendingResult = goAsync();
            final CountDownLatch latch = new CountDownLatch(1);
            IncomingCallManager.getInstance(appCtx).rejectCall(
                    appCtx,
                    callId,
                    sessionId,
                    "Declined from notification",
                    true,
                    latch::countDown
            );
            awaitCompletionWithinBudget(pendingResult, latch, "decline");
        }
    }

    private void awaitCompletionWithinBudget(PendingResult pendingResult, CountDownLatch latch, String actionName) {
        if (pendingResult == null) return;
        CALL_ACTION_EXECUTOR.submit(() -> {
            try {
                boolean finished = latch.await(RECEIVER_TIMEOUT_MS, TimeUnit.MILLISECONDS);
                if (!finished) {
                    Log.w(TAG, "[CALL_ACTION] Background " + actionName + " backend sync reached 8.5s receiver budget");
                }
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                Log.w(TAG, "[CALL_ACTION] Interrupted while awaiting " + actionName + ": " + ie.getMessage());
            } finally {
                try {
                    pendingResult.finish();
                } catch (Exception e) {
                    Log.w(TAG, "[CALL_ACTION] pendingResult.finish error: " + e.getMessage());
                }
            }
        });
    }
}
