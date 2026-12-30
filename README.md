# SwapSkill

SwapSkill is a peer-to-peer skill exchange platform with real-time chat, session scheduling, voice and video calls, push notifications, and mobile support via Capacitor.

## Prerequisites

- Node.js 20+ and npm
- Firebase project configuration (Firestore, Authentication, Storage)
- Optional for WebRTC relay in strict NAT networks: Metered TURN credentials (`METERED_APP_NAME` + `METERED_SECRET_KEY`, or static fallback variables)
- For Android builds: Android Studio / Android SDK and Java 17+

## Environment Setup

Copy `.env.example` to `.env` and fill in your Firebase and server-side configuration values. Never commit `.env` or prefix private server credentials with `VITE_`.

## Local Development

1. Install dependencies:

   ```bash
   npm install
   ```

2. Start the development server (runs Express + Vite middleware on port 3000):

   ```bash
   npm run dev
   ```

3. Run type-checking and automated tests:

   ```bash
   npm run lint
   node --import tsx --test tests/*.test.ts
   ```

## Production & Mobile Builds

### Web + Server Bundle

```bash
npm install
npm run build
npm start
```

### Android (Capacitor)

```bash
npm install
npm run android:build
```

Then open the `android/` directory in Android Studio to build or run the APK/AAB on a device or emulator.

#### Bumping Android Version & Building Release

Pass `-PversionCode` and `-PversionName` to Gradle (or set `VERSION_CODE` / `VERSION_NAME` env vars) when building updates so they install cleanly over previous builds:

```bash
cd android
./gradlew assembleRelease -PversionCode=2 -PversionName=1.0.1
```

Always increment `versionCode` strictly above the previously installed build and sign with the same release keystore so Android permits in-place upgrades.
