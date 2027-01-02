# ==============================================================================
# SwapSkill ProGuard / R8 Rules for Release Builds (minifyEnabled true)
# ==============================================================================

# Preserve line numbers, source file markers, generics, and annotations so
# release stack traces remain actionable without disabling minification.
-keepattributes SourceFile,LineNumberTable,Exceptions,InnerClasses,Signature,EnclosingMethod,*Annotation*
-renamesourcefileattribute SourceFile

# ------------------------------------------------------------------------------
# 1. Capacitor Core & Reflection-Discovered Plugin Architecture
# ------------------------------------------------------------------------------
# Capacitor's PluginManager discovers plugins and @PluginMethod / @PermissionCallback /
# @ActivityCallback handlers via reflection at runtime.
-keep class com.getcapacitor.** { *; }
-keep class * extends com.getcapacitor.Plugin { *; }
-keep class * extends com.getcapacitor.BridgeActivity { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclasseswithmembers class * {
    @com.getcapacitor.annotation.CapacitorPlugin <init>(...);
}
-keepclasseswithmembers class * {
    @com.getcapacitor.annotation.PluginMethod <methods>;
}
-keepclasseswithmembers class * {
    @com.getcapacitor.annotation.PermissionCallback <methods>;
}
-keepclasseswithmembers class * {
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}

# Explicit keeps for all Capacitor & Capgo plugins bundled in SwapSkill:
# - @capacitor/app, camera, haptics, keyboard, local-notifications, network,
#   push-notifications, status-bar
# - @capgo/capacitor-social-login + Google Credential Manager / Auth libraries
-keep class com.capacitorjs.plugins.app.** { *; }
-keep class com.capacitorjs.plugins.camera.** { *; }
-keep class com.capacitorjs.plugins.haptics.** { *; }
-keep class com.capacitorjs.plugins.keyboard.** { *; }
-keep class com.capacitorjs.plugins.localnotifications.** { *; }
-keep class com.capacitorjs.plugins.network.** { *; }
-keep class com.capacitorjs.plugins.pushnotifications.** { *; }
-keep class com.capacitorjs.plugins.statusbar.** { *; }
-keep class ee.forgr.capacitor.social.login.** { *; }
-keep class androidx.credentials.** { *; }
-keep class com.google.android.libraries.identity.googleid.** { *; }
-dontwarn ee.forgr.capacitor.social.login.**
-dontwarn androidx.credentials.**

# ------------------------------------------------------------------------------
# 2. SwapSkill Custom Native Components (com.swapskill.app)
# ------------------------------------------------------------------------------
# Keep MainActivity, custom Capacitor plugins, foreground services, FCM service,
# notification action receivers, call UI, audio player, and screen share server.
-keep class com.swapskill.app.** { *; }
-keep public class com.swapskill.app.MainActivity { *; }
-keep public class com.swapskill.app.CallForegroundPlugin { *; }
-keep public class com.swapskill.app.CallForegroundService { *; }
-keep public class com.swapskill.app.IncomingCallManager { *; }
-keep public class com.swapskill.app.IncomingCallActivity { *; }
-keep public class com.swapskill.app.SwapSkillMessagingService { *; }
-keep public class com.swapskill.app.ChatActionReceiver { *; }
-keep public class com.swapskill.app.CallActionReceiver { *; }
-keep public class com.swapskill.app.MessageSoundPlayer { *; }
-keep public class com.swapskill.app.AndroidScreenShareManager { *; }
-keep public class com.swapskill.app.SafeStorageUtils { *; }

# Keep R$raw and R$drawable entries looked up by name or referenced by
# notifications/MediaPlayer so shrinkResources true never strips sounds or icons.
-keep class com.swapskill.app.R$raw { *; }
-keep class com.swapskill.app.R$drawable { *; }
-keep class com.swapskill.app.R$string { *; }

# ------------------------------------------------------------------------------
# 3. Android Components Instantiated by OS Reflection (Manifest Entries)
# ------------------------------------------------------------------------------
-keep public class * extends android.app.Activity {
    public <init>(...);
}
-keep public class * extends android.app.Service {
    public <init>(...);
}
-keep public class * extends android.content.BroadcastReceiver {
    public <init>(...);
}
-keep public class * extends android.content.ContentProvider {
    public <init>(...);
}
-keepclassmembers class * implements android.os.Parcelable {
    public static final ** CREATOR;
}
-keepnames class * implements java.io.Serializable
-keepclassmembers class * implements java.io.Serializable {
    static final long serialVersionUID;
    private static final java.io.ObjectStreamField[] serialPersistentFields;
    private void writeObject(java.io.ObjectOutputStream);
    private void readObject(java.io.ObjectInputStream);
    java.lang.Object writeReplace();
    java.lang.Object readResolve();
}

# ------------------------------------------------------------------------------
# 4. Firebase & Google Play Services (FCM, Auth, Transport, Protobuf)
# ------------------------------------------------------------------------------
-keep class com.google.firebase.** { *; }
-keep class com.google.android.gms.** { *; }
-keep class com.google.android.datatransport.** { *; }
-keep class com.google.protobuf.** { *; }
-keepnames class com.google.android.gms.common.api.**
-dontwarn com.google.firebase.**
-dontwarn com.google.android.gms.**
-dontwarn com.google.errorprone.annotations.**

# ------------------------------------------------------------------------------
# 5. WebRTC & Native JNI Entry Points
# ------------------------------------------------------------------------------
# Protect org.webrtc.** and any native JNI methods whose C/C++ bindings rely on
# unmangled Java class and method signatures.
-keep class org.webrtc.** { *; }
-dontwarn org.webrtc.**
-keepclasseswithmembers,includedescriptorclasses class * {
    native <methods>;
}

# ------------------------------------------------------------------------------
# 6. Cordova Bridges, WebView JS Interfaces, JSON/Gson & Enums
# ------------------------------------------------------------------------------
-keep class org.apache.cordova.** { *; }
-dontwarn org.apache.cordova.**
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
-keepclassmembers enum * {
    public static **[] values();
    public static ** valueOf(java.lang.String);
}

# ------------------------------------------------------------------------------
# 7. Strip only verbose/debug logs in release builds (preserve Log.w / Log.e / Log.i)
# ------------------------------------------------------------------------------
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
    public static boolean isLoggable(java.lang.String, int);
}
