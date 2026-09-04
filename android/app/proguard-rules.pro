# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# audit J11: minifyEnabled was hardcoded false, meaning release builds shipped
# entirely unobfuscated/unshrunk. Capacitor plugin AARs already bundle their
# own consumer ProGuard rules (keeping their native<->JS bridge classes), so
# enabling R8 here is expected to be safe -- these extra rules cover the
# WebView JS interface and JSON model classes most likely to break under
# aggressive stripping if a plugin's consumer rules ever miss something.
# IMPORTANT: test a signed release build on a real device before shipping to
# Play Store after this change -- R8 misbehavior (if any) only shows up in a
# release build, never in `npx cap run android`'s debug build.

-keepclassmembers class * extends android.webkit.WebChromeClient {
    public *;
}
-keepclassmembers class * extends android.webkit.WebViewClient {
    public *;
}
-keepclassmembers class fqcn.of.javascript.interface.for.webview {
    public *;
}

# Firebase Cloud Messaging / Admin SDK model classes are deserialized via
# reflection -- keep field names intact.
-keep class com.google.firebase.** { *; }
-dontwarn com.google.firebase.**

# Capacitor's own bridge and plugin classes.
-keep class com.getcapacitor.** { *; }
-dontwarn com.getcapacitor.**

# Uncomment this to preserve the line number information for
# debugging stack traces.
-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
-renamesourcefileattribute SourceFile
