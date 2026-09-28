import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.impuls',
  appName: 'Impuls',
  webDir: 'dist',
  plugins: {
    FirebaseAuthentication: {
      skipNativeAuth: false,
      // App Store/Play Store compliance review, 2026-09-08: "apple.com" was
      // missing here even though App.tsx calls
      // FirebaseAuthentication.signInWithApple({}) in the native path --
      // per @capacitor-firebase/authentication's own docs, `providers`
      // controls which sign-in providers the plugin actually loads
      // natively (Android/iOS), not just which buttons the JS shows. With
      // only "google.com" listed, that Apple call would fail at runtime on
      // a real device despite the button being visible in the UI -- also a
      // direct violation of Apple's Guideline 4.8 (Sign in with Apple must
      // work, not just appear, when other social logins are offered).
      providers: ["google.com", "apple.com"]
    },
    // Audit round 20: native push moved to @capacitor-firebase/messaging --
    // @capacitor/push-notifications returns a raw APNs token on iOS, which
    // the FCM-based Cloud Functions (streakReminders, duelNotifications)
    // can't send to. This plugin returns an FCM token on both platforms.
    FirebaseMessaging: {
      presentationOptions: ["alert", "badge", "sound"]
    }
  },
  // Required by @capacitor-firebase/messaging with Swift Package Manager
  // (package identity collision, capacitor-firebase#959).
  experimental: {
    ios: {
      spm: {
        packageOptions: {
          "@capacitor-firebase/messaging": {
            symlink: true
          }
        }
      }
    }
  }
};

export default config;
