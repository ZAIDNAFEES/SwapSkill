package com.swapskill.app;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.util.Log;
import androidx.core.app.RemoteInput;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/**
 * Handles incoming chat notification action intents (Inline Reply, Mute, Mark as Read).
 * Keeps MessagingStyle stacked bubbles open & interactive across consecutive inline replies.
 */
public class ChatActionReceiver extends BroadcastReceiver {

    public static final String ACTION_MARK_READ = "com.swapskill.app.ACTION_MARK_READ";
    public static final String ACTION_MUTE = "com.swapskill.app.ACTION_MUTE";
    public static final String ACTION_REPLY = "com.swapskill.app.ACTION_REPLY";
    public static final String KEY_TEXT_REPLY = "key_text_reply";
    private static final String TAG = "ChatActionReceiver";
    private static final long RECEIVER_TIMEOUT_MS = 8500L;
    private static final ExecutorService RECEIVER_COORDINATOR_EXECUTOR = Executors.newCachedThreadPool();
    private static final ExecutorService HTTP_WORKER_EXECUTOR = Executors.newCachedThreadPool();

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        final Context appCtx = context.getApplicationContext() != null ? context.getApplicationContext() : context;
        String action = intent.getAction();
        String chatId = intent.getStringExtra("chatId");
        int notifId = intent.getIntExtra("notifId", 0);
        String senderId = intent.getStringExtra("senderId");
        String senderName = intent.getStringExtra("senderName");
        String senderPhoto = intent.getStringExtra("senderPhoto");
        String recipientId = intent.getStringExtra("recipientId");

        android.content.SharedPreferences prefs = SafeStorageUtils.getDeviceProtectedSharedPreferences(appCtx, "swapskill_fcm_prefs");
        String currentUserId = prefs != null ? prefs.getString("current_user_id", null) : null;
        String cachedDisplayName = prefs != null ? prefs.getString("current_display_name", null) : null;

        if (recipientId == null || recipientId.isEmpty()) {
            recipientId = currentUserId;
        }

        String backendUrl = intent.getStringExtra("backendUrl");
        NotificationManager nm = (NotificationManager) appCtx.getSystemService(Context.NOTIFICATION_SERVICE);

        if (ACTION_MUTE.equals(action)) {
            Log.i(TAG, "[CHAT_ACTION] User muted chat from notification: chatId=" + chatId);
            if (chatId != null && !chatId.isEmpty()) {
                SwapSkillMessagingService.setChatMuted(appCtx, chatId, true);
                SwapSkillMessagingService.clearChatMessageHistory(appCtx, chatId);
                CallForegroundPlugin.notifyChatMutedNatively(chatId);
            }
            if (nm != null && notifId != 0) {
                nm.cancel(notifId);
            }
        } else if (ACTION_MARK_READ.equals(action)) {
            Log.i(TAG, "[CHAT_ACTION] User marked chat as read: chatId=" + chatId + " notifId=" + notifId);
            if (chatId != null && !chatId.isEmpty()) {
                SwapSkillMessagingService.clearChatMessageHistory(appCtx, chatId);
                CallForegroundPlugin.notifyChatMarkedReadNatively(chatId);
            }
            if (nm != null && notifId != 0) {
                nm.cancel(notifId);
            }

            String readPayload = "{\"chatId\":\"" + escapeJson(chatId) + "\",\"userId\":\"" + escapeJson(recipientId != null ? recipientId : "") + "\"}";
            final PendingResult pendingResult = goAsync();
            sendAsyncApiRequest(appCtx, chatId, senderName, "/api/chat/mark-read", readPayload, backendUrl, pendingResult);

        } else if (ACTION_REPLY.equals(action)) {
            Bundle remoteInput = RemoteInput.getResultsFromIntent(intent);
            CharSequence replyText = remoteInput != null ? remoteInput.getCharSequence(KEY_TEXT_REPLY) : null;

            if (replyText != null && replyText.toString().trim().length() > 0 && chatId != null && !chatId.isEmpty()) {
                String replyString = replyText.toString().trim();
                long nowMs = System.currentTimeMillis();
                String clientMsgId = "native_reply_" + nowMs + "_" + Integer.toHexString(replyString.hashCode() & 0xffff);
                Log.i(TAG, "[CHAT_ACTION] User replied inline (staying in background): chatId=" + chatId + " msgId=" + clientMsgId);

                // Keep MessagingStyle notification open silently with stacked "You: <reply>" + active Reply/Mute buttons
                SwapSkillMessagingService.postChatMessagingNotification(
                        appCtx,
                        chatId,
                        senderId,
                        senderName,
                        senderPhoto,
                        recipientId,
                        replyString,
                        backendUrl,
                        true,
                        clientMsgId
                );

                // Deduce senderId (me) and recipientId (partner)
                String myUserId = currentUserId != null && !currentUserId.isEmpty() ? currentUserId : recipientId;
                if ((myUserId == null || myUserId.isEmpty()) && chatId.contains("_") && senderId != null) {
                    String[] parts = chatId.split("_");
                    if (parts.length == 2) {
                        myUserId = parts[0].equals(senderId) ? parts[1] : parts[0];
                    }
                }
                String targetRecipientId = senderId;
                if ((targetRecipientId == null || targetRecipientId.isEmpty()) && chatId.contains("_") && myUserId != null) {
                    String[] parts = chatId.split("_");
                    if (parts.length == 2) {
                        targetRecipientId = parts[0].equals(myUserId) ? parts[1] : parts[0];
                    }
                }

                // Queue optimistic reply so opening the chat renders reply immediately
                SwapSkillMessagingService.queueLocalReplyPayload(appCtx, chatId, myUserId, replyString, clientMsgId);

                String myDisplayName = (cachedDisplayName != null && !cachedDisplayName.trim().isEmpty())
                        ? cachedDisplayName.trim()
                        : "SwapSkill User";

                // Send reply to Firestore + FCM via backend endpoint while keeping receiver alive with goAsync()
                String replyPayload = "{\"chatId\":\"" + escapeJson(chatId)
                        + "\",\"text\":\"" + escapeJson(replyString)
                        + "\",\"clientMsgId\":\"" + escapeJson(clientMsgId)
                        + "\",\"senderId\":\"" + escapeJson(myUserId != null ? myUserId : "")
                        + "\",\"recipientId\":\"" + escapeJson(targetRecipientId != null ? targetRecipientId : "")
                        + "\",\"senderName\":\"" + escapeJson(myDisplayName) + "\"}";
                final PendingResult pendingResult = goAsync();
                final String finalMyUserId = myUserId != null ? myUserId : "";
                final String finalTargetRecipientId = targetRecipientId != null ? targetRecipientId : "";
                final String finalChatId = chatId;
                sendChatReplyAsync(
                        appCtx,
                        finalChatId,
                        finalMyUserId,
                        finalTargetRecipientId,
                        senderName,
                        myDisplayName,
                        replyString,
                        clientMsgId,
                        nowMs,
                        replyPayload,
                        backendUrl,
                        pendingResult
                );
            } else {
                Log.d(TAG, "[CHAT_ACTION] Ignoring empty inline reply without launching app.");
            }
        }
    }

    private void sendChatReplyAsync(
            Context appCtx,
            String chatId,
            String senderId,
            String recipientId,
            String partnerName,
            String senderName,
            String replyText,
            String clientMsgId,
            long timestampMs,
            String jsonPayload,
            String backendUrl,
            PendingResult pendingResult
    ) {
        RECEIVER_COORDINATOR_EXECUTOR.submit(() -> {
            Future<?> worker = HTTP_WORKER_EXECUTOR.submit(() -> {
                boolean delivered = false;
                try {
                    delivered = SwapSkillMessagingService.postJsonWithAuthRetry(
                            appCtx,
                            "/api/chat/send-reply",
                            jsonPayload,
                            backendUrl,
                            TAG
                    );
                    if (!delivered) {
                        Log.w(TAG, "[CHAT_ACTION] Reply failed after auth refresh retry; queuing locally and showing fallback notice: chatId=" + chatId);
                        SwapSkillMessagingService.queueUnsentReplyPayload(
                                appCtx,
                                chatId,
                                senderId,
                                recipientId,
                                senderName,
                                replyText,
                                clientMsgId
                        );
                        SwapSkillMessagingService.showActionFailedNotification(
                                appCtx,
                                chatId,
                                partnerName != null && !partnerName.trim().isEmpty() ? partnerName.trim() : "SwapSkill",
                                "Couldn't send, tap to open"
                        );
                    }
                    try {
                        com.getcapacitor.JSObject replyObj = new com.getcapacitor.JSObject();
                        replyObj.put("chatId", chatId);
                        replyObj.put("text", replyText);
                        replyObj.put("senderId", senderId);
                        replyObj.put("recipientId", recipientId);
                        replyObj.put("senderName", senderName);
                        replyObj.put("messageId", clientMsgId);
                        replyObj.put("timestamp", timestampMs);
                        replyObj.put("synced", delivered);
                        CallForegroundPlugin.notifyMessageRepliedNatively(replyObj);
                    } catch (Exception e) {
                        Log.w(TAG, "Failed to notify JS listener of inline reply: " + e.getMessage());
                    }
                } catch (Exception e) {
                    Log.w(TAG, "[CHAT_ACTION] Unhandled error in reply worker: " + e.getMessage());
                }
            });
            try {
                worker.get(RECEIVER_TIMEOUT_MS, TimeUnit.MILLISECONDS);
            } catch (Exception e) {
                worker.cancel(true);
                Log.w(TAG, "[CHAT_ACTION] Inline reply timed out before 10s receiver limit; saving offline fallback: " + e.getMessage());
                SwapSkillMessagingService.queueUnsentReplyPayload(
                        appCtx,
                        chatId,
                        senderId,
                        recipientId,
                        senderName,
                        replyText,
                        clientMsgId
                );
                SwapSkillMessagingService.showActionFailedNotification(
                        appCtx,
                        chatId,
                        partnerName != null && !partnerName.trim().isEmpty() ? partnerName.trim() : "SwapSkill",
                        "Couldn't send, tap to open"
                );
            } finally {
                if (pendingResult != null) {
                    try {
                        pendingResult.finish();
                    } catch (Exception e) {
                        Log.w(TAG, "pendingResult.finish error: " + e.getMessage());
                    }
                }
            }
        });
    }

    private void sendAsyncApiRequest(
            Context appCtx,
            String chatId,
            String senderName,
            String endpoint,
            String jsonPayload,
            String backendUrl,
            PendingResult pendingResult
    ) {
        RECEIVER_COORDINATOR_EXECUTOR.submit(() -> {
            Future<?> worker = HTTP_WORKER_EXECUTOR.submit(() -> {
                boolean ok = SwapSkillMessagingService.postJsonWithAuthRetry(
                        appCtx,
                        endpoint,
                        jsonPayload,
                        backendUrl,
                        TAG
                );
                if (!ok) {
                    Log.w(TAG, "[CHAT_ACTION] Action request failed at " + endpoint);
                    SwapSkillMessagingService.showActionFailedNotification(
                            appCtx,
                            chatId,
                            senderName != null && !senderName.trim().isEmpty() ? senderName.trim() : "SwapSkill",
                            "Couldn't send, tap to open"
                    );
                }
            });
            try {
                worker.get(RECEIVER_TIMEOUT_MS, TimeUnit.MILLISECONDS);
            } catch (Exception e) {
                worker.cancel(true);
                Log.w(TAG, "[CHAT_ACTION] Action request timed out (" + endpoint + "): " + e.getMessage());
            } finally {
                if (pendingResult != null) {
                    try {
                        pendingResult.finish();
                    } catch (Exception e) {
                        Log.w(TAG, "pendingResult.finish error: " + e.getMessage());
                    }
                }
            }
        });
    }

    private String escapeJson(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\")
                .replace("\"", "\\\"")
                .replace("\b", "\\b")
                .replace("\f", "\\f")
                .replace("\n", "\\n")
                .replace("\r", "\\r")
                .replace("\t", "\\t");
    }
}
