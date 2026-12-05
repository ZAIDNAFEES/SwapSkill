package com.swapskill.app;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import androidx.core.app.RemoteInput;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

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

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        String chatId = intent.getStringExtra("chatId");
        int notifId = intent.getIntExtra("notifId", 0);
        String senderId = intent.getStringExtra("senderId");
        String senderName = intent.getStringExtra("senderName");
        String senderPhoto = intent.getStringExtra("senderPhoto");
        String recipientId = intent.getStringExtra("recipientId");

        android.content.SharedPreferences prefs = SafeStorageUtils.getDeviceProtectedSharedPreferences(context, "swapskill_fcm_prefs");
        String currentUserId = prefs != null ? prefs.getString("current_user_id", null) : null;
        String cachedDisplayName = prefs != null ? prefs.getString("current_display_name", null) : null;

        if (recipientId == null || recipientId.isEmpty()) {
            recipientId = currentUserId;
        }

        String backendUrl = intent.getStringExtra("backendUrl");
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);

        if (ACTION_MUTE.equals(action)) {
            Log.i(TAG, "[CHAT_ACTION] User muted chat from notification: chatId=" + chatId);
            if (chatId != null && !chatId.isEmpty()) {
                SwapSkillMessagingService.setChatMuted(context, chatId, true);
                SwapSkillMessagingService.clearChatMessageHistory(context, chatId);
                CallForegroundPlugin.notifyChatMutedNatively(chatId);
            }
            if (nm != null && notifId != 0) {
                nm.cancel(notifId);
            }
        } else if (ACTION_MARK_READ.equals(action)) {
            Log.i(TAG, "[CHAT_ACTION] User marked chat as read: chatId=" + chatId + " notifId=" + notifId);
            if (chatId != null && !chatId.isEmpty()) {
                SwapSkillMessagingService.clearChatMessageHistory(context, chatId);
            }
            if (nm != null && notifId != 0) {
                nm.cancel(notifId);
            }

            String readPayload = "{\"chatId\":\"" + escapeJson(chatId) + "\",\"userId\":\"" + escapeJson(recipientId != null ? recipientId : "") + "\"}";
            final PendingResult pendingResult = goAsync();
            sendAsyncApiRequest(context, "/api/chat/mark-read", readPayload, backendUrl, pendingResult);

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
                        context,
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
                SwapSkillMessagingService.queueLocalReplyPayload(context, chatId, myUserId, replyString, clientMsgId);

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
                        context,
                        finalChatId,
                        finalMyUserId,
                        finalTargetRecipientId,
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
            Context context,
            String chatId,
            String senderId,
            String recipientId,
            String senderName,
            String replyText,
            String clientMsgId,
            long timestampMs,
            String jsonPayload,
            String backendUrl,
            PendingResult pendingResult
    ) {
        new Thread(() -> {
            boolean delivered = false;
            try {
                delivered = postJsonToBackend(context, "/api/chat/send-reply", jsonPayload, backendUrl);
                if (!delivered) {
                    Log.w(TAG, "[CHAT_ACTION] Backend reply failed/expired; queueing for JS auto-sync: chatId=" + chatId + " msgId=" + clientMsgId);
                    SwapSkillMessagingService.queueUnsentReplyPayload(
                            context,
                            chatId,
                            senderId,
                            recipientId,
                            senderName,
                            replyText,
                            clientMsgId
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
                } catch (Exception ignored) {}
            } finally {
                if (pendingResult != null) {
                    try {
                        pendingResult.finish();
                    } catch (Exception ignored) {}
                }
            }
        }).start();
    }

    private void sendAsyncApiRequest(Context context, String endpoint, String jsonPayload, String backendUrl, PendingResult pendingResult) {
        new Thread(() -> {
            try {
                postJsonToBackend(context, endpoint, jsonPayload, backendUrl);
            } finally {
                if (pendingResult != null) {
                    try {
                        pendingResult.finish();
                    } catch (Exception ignored) {}
                }
            }
        }).start();
    }

    private boolean postJsonToBackend(Context context, String endpoint, String jsonPayload, String backendUrl) {
        try {
            android.content.SharedPreferences prefs = SafeStorageUtils.getDeviceProtectedSharedPreferences(context, "swapskill_fcm_prefs");
            String customBackend = prefs != null ? prefs.getString("backend_api_url", null) : null;
            String idToken = prefs != null ? prefs.getString("current_id_token", null) : null;

            java.util.List<String> endpoints = new java.util.ArrayList<>();
            if (SwapSkillMessagingService.isAllowedBackendOrigin(backendUrl)) {
                endpoints.add(backendUrl.trim().replaceAll("/+$", "") + endpoint);
            }
            if (SwapSkillMessagingService.isAllowedBackendOrigin(customBackend)) {
                String candidate = customBackend.trim().replaceAll("/+$", "") + endpoint;
                if (!endpoints.contains(candidate)) {
                    endpoints.add(candidate);
                }
            }
            if (!endpoints.contains("https://swap-skill1.vercel.app" + endpoint)) {
                endpoints.add("https://swap-skill1.vercel.app" + endpoint);
            }
            if (!endpoints.contains("http://127.0.0.1:3000" + endpoint)) {
                endpoints.add("http://127.0.0.1:3000" + endpoint);
            }

            for (String urlStr : endpoints) {
                if (!SwapSkillMessagingService.isAllowedBackendOrigin(urlStr)) continue;
                try {
                    URL url = new URL(urlStr);
                    HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                    conn.setRequestMethod("POST");
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestProperty("Content-Type", "application/json");
                    if (idToken != null && !idToken.trim().isEmpty()) {
                        conn.setRequestProperty("Authorization", "Bearer " + idToken.trim());
                    }
                    conn.setConnectTimeout(3500);
                    conn.setReadTimeout(4500);
                    conn.setDoOutput(true);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(jsonPayload.getBytes(StandardCharsets.UTF_8));
                    }
                    int responseCode = conn.getResponseCode();
                    conn.disconnect();
                    if (responseCode >= 200 && responseCode < 300) {
                        Log.i(TAG, "[API_SUCCESS] Chat action dispatched to " + urlStr + " (code=" + responseCode + ")");
                        return true;
                    } else {
                        Log.w(TAG, "[API_FAIL] Endpoint " + urlStr + " returned code=" + responseCode);
                    }
                } catch (Exception e) {
                    Log.w(TAG, "[API_FAIL] Endpoint " + urlStr + " error: " + e.getMessage());
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "[API_ERROR] Chat action request failed: " + e.getMessage());
        }
        return false;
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
