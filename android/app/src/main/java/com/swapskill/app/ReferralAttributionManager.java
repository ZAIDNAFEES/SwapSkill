package com.swapskill.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.RemoteException;
import android.util.Log;
import com.android.installreferrer.api.InstallReferrerClient;
import com.android.installreferrer.api.InstallReferrerStateListener;
import com.android.installreferrer.api.ReferrerDetails;
import java.util.Locale;

/**
 * Captures and persists Campus Ambassador referral codes from:
 * 1) Android App Links (`https://swapskill.app/ref/{REFERRAL_CODE}`)
 * 2) Google Play Install Referrer (`referral_code={REFERRAL_CODE}`) on first launch
 */
public final class ReferralAttributionManager {

    private static final String TAG = "ReferralAttribution";
    private static final String PREFS_NAME = "swapskill_referral_prefs";
    private static final String KEY_CODE = "pending_referral_code";
    private static final String KEY_SOURCE = "pending_referral_source";
    private static final String KEY_CAPTURED_AT = "pending_referral_captured_at";
    private static final String KEY_PLAY_REFERRER_CHECKED = "play_install_referrer_checked";

    private static volatile boolean installReferrerQueryInFlight = false;

    private ReferralAttributionManager() {}

    public static String normalizeReferralCode(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]", "");
        if (cleaned.length() < 3 || cleaned.length() > 32) {
            return "";
        }
        return cleaned;
    }

    public static final class PendingReferral {
        public final String referralCode;
        public final String attributionSource;

        public PendingReferral(String referralCode, String attributionSource) {
            this.referralCode = referralCode;
            this.attributionSource = attributionSource;
        }
    }

    private static SharedPreferences getPrefs(Context context) {
        if (context == null) return null;
        Context appCtx = context.getApplicationContext() != null ? context.getApplicationContext() : context;
        return appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static void savePendingReferral(Context context, String rawCode, String source, boolean overwriteExisting) {
        String cleanCode = normalizeReferralCode(rawCode);
        if (cleanCode.isEmpty()) return;

        SharedPreferences prefs = getPrefs(context);
        if (prefs == null) return;

        String existing = normalizeReferralCode(prefs.getString(KEY_CODE, ""));
        if (!existing.isEmpty() && !overwriteExisting) {
            return;
        }

        String cleanSource = "play_install_referrer".equals(source) ? "play_install_referrer" : "app_link";
        prefs.edit()
                .putString(KEY_CODE, cleanCode)
                .putString(KEY_SOURCE, cleanSource)
                .putLong(KEY_CAPTURED_AT, System.currentTimeMillis())
                .apply();

        Log.i(TAG, "Captured pending referral code (" + cleanSource + ")");
        CallForegroundPlugin.notifyReferralCapturedNatively(cleanCode, cleanSource);
    }

    public static PendingReferral getPendingReferral(Context context) {
        SharedPreferences prefs = getPrefs(context);
        if (prefs == null) return null;
        String code = normalizeReferralCode(prefs.getString(KEY_CODE, ""));
        if (code.isEmpty()) return null;
        String source = prefs.getString(KEY_SOURCE, "app_link");
        if (!"play_install_referrer".equals(source) && !"app_link".equals(source)) {
            source = "app_link";
        }
        return new PendingReferral(code, source);
    }

    public static void clearPendingReferral(Context context) {
        SharedPreferences prefs = getPrefs(context);
        if (prefs == null) return;
        prefs.edit()
                .remove(KEY_CODE)
                .remove(KEY_SOURCE)
                .remove(KEY_CAPTURED_AT)
                .apply();
    }

    public static String extractCodeFromUri(Uri uri) {
        if (uri == null) return "";

        String path = uri.getPath();
        if (path != null) {
            String trimmedPath = path.trim();
            if (trimmedPath.regionMatches(true, 0, "/ref/", 0, 5)) {
                String tail = trimmedPath.substring(5).split("/")[0];
                String code = normalizeReferralCode(tail);
                if (!code.isEmpty()) {
                    return code;
                }
            }
        }

        // Support swapskill://ref/{CODE}
        if ("swapskill".equalsIgnoreCase(uri.getScheme()) && "ref".equalsIgnoreCase(uri.getHost()) && path != null) {
            String tail = path.replaceFirst("^/+", "").split("/")[0];
            String code = normalizeReferralCode(tail);
            if (!code.isEmpty()) {
                return code;
            }
        }

        String qReferralCode = normalizeReferralCode(uri.getQueryParameter("referral_code"));
        if (!qReferralCode.isEmpty()) return qReferralCode;

        String qRef = normalizeReferralCode(uri.getQueryParameter("ref"));
        if (!qRef.isEmpty()) return qRef;

        return "";
    }

    public static boolean captureFromIntent(Context context, Intent intent) {
        if (context == null || intent == null) return false;
        Uri data = intent.getData();
        if (data == null) return false;

        String code = extractCodeFromUri(data);
        if (code.isEmpty()) return false;

        // Explicit App Link click always takes precedence over cached Play Install Referrer
        savePendingReferral(context, code, "app_link", true);
        return true;
    }

    public static void capturePlayInstallReferrerOnFirstLaunch(Context context) {
        if (context == null) return;
        final Context appCtx = context.getApplicationContext() != null ? context.getApplicationContext() : context;
        final SharedPreferences prefs = getPrefs(appCtx);
        if (prefs == null) return;

        if (prefs.getBoolean(KEY_PLAY_REFERRER_CHECKED, false)) {
            return;
        }
        if (installReferrerQueryInFlight) {
            return;
        }
        installReferrerQueryInFlight = true;

        try {
            final InstallReferrerClient referrerClient = InstallReferrerClient.newBuilder(appCtx).build();
            referrerClient.startConnection(new InstallReferrerStateListener() {
                @Override
                public void onInstallReferrerSetupFinished(int responseCode) {
                    try {
                        if (responseCode == InstallReferrerClient.InstallReferrerResponse.OK) {
                            ReferrerDetails response = referrerClient.getInstallReferrer();
                            String rawReferrer = response != null ? response.getInstallReferrer() : null;
                            String parsedCode = parsePlayReferrerString(rawReferrer);
                            if (!parsedCode.isEmpty()) {
                                savePendingReferral(appCtx, parsedCode, "play_install_referrer", false);
                            }
                            prefs.edit().putBoolean(KEY_PLAY_REFERRER_CHECKED, true).apply();
                        } else if (
                            responseCode == InstallReferrerClient.InstallReferrerResponse.FEATURE_NOT_SUPPORTED ||
                            responseCode == InstallReferrerClient.InstallReferrerResponse.DEVELOPER_ERROR ||
                            responseCode == InstallReferrerClient.InstallReferrerResponse.PERMISSION_ERROR
                        ) {
                            prefs.edit().putBoolean(KEY_PLAY_REFERRER_CHECKED, true).apply();
                        }
                    } catch (RemoteException e) {
                        Log.w(TAG, "InstallReferrer RemoteException: " + e.getMessage());
                    } catch (Throwable t) {
                        Log.w(TAG, "InstallReferrer handling failed: " + t.getMessage());
                    } finally {
                        installReferrerQueryInFlight = false;
                        try {
                            referrerClient.endConnection();
                        } catch (Exception ignored) {
                            // Ignore disconnect failure on cleanup
                        }
                    }
                }

                @Override
                public void onInstallReferrerServiceDisconnected() {
                    installReferrerQueryInFlight = false;
                }
            });
        } catch (Throwable t) {
            installReferrerQueryInFlight = false;
            Log.w(TAG, "InstallReferrer client init failed: " + t.getMessage());
        }
    }

    public static String parsePlayReferrerString(String rawReferrer) {
        if (rawReferrer == null || rawReferrer.trim().isEmpty()) return "";
        try {
            String normalized = rawReferrer.trim();
            if (normalized.startsWith("?")) {
                normalized = normalized.substring(1);
            }
            Uri synthetic = Uri.parse("https://swapskill.app/?" + normalized);
            String code = normalizeReferralCode(synthetic.getQueryParameter("referral_code"));
            if (!code.isEmpty()) return code;
            String alt = normalizeReferralCode(synthetic.getQueryParameter("ref"));
            if (!alt.isEmpty()) return alt;
        } catch (Exception e) {
            Log.w(TAG, "Failed parsing Play Install Referrer string: " + e.getMessage());
        }
        return "";
    }
}
