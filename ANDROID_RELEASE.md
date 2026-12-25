# Building the Android app

For whoever builds and publishes the APK. For the server and the order of a release, see
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## What is in the build

- Package `com.zozar.app`, signed with the key EAS holds. Keep using that key, or phones
  will refuse the update.
- The native alarm module, with three alarm sounds and Android's default sound.
- The server address, set in the `preview` profile of `eas.json`. It is public.

The app contains no secrets, no microphone or camera access, and no push service.

## Build

1. Raise `version` and `android.versionCode` in `app.json`, and `version` in
   `package.json`. Android won't install a lower `versionCode` over a higher one.
2. Run the checks:

   ```bash
   npm run typecheck
   npm run test:alarms
   npm run verify:contrast
   npx expo-doctor
   ```

3. Commit, then build. EAS builds only from a clean commit.

   ```bash
   npx eas-cli build --platform android --profile preview
   ```

4. Make sure the alarm module is in the APK. Builds from late November 2026 left it out,
   and an app without it can't ring. This should list the `ZoZarAlarm` classes:

   ```bash
   mkdir -p /tmp/zozar-apk && unzip -qo zozar.apk 'classes*.dex' -d /tmp/zozar-apk
   strings /tmp/zozar-apk/classes*.dex | grep ZoZarAlarm | sort -u | head
   ```

5. Try it on a phone, then attach it to a GitHub release as `zozar.apk`. The README links
   to that name.

## Try it on a phone

Emulators don't show how a phone maker's battery rules treat alarms.

- [ ] Install over the previous version. You stay signed in and your alarms are still there.
- [ ] An alarm set three minutes ahead rings with the phone locked.
- [ ] Snooze rings again.
- [ ] After a restart, an alarm rings before the phone is unlocked.
- [ ] An alarm rings after the app is swiped away.
- [ ] An alarm rings after a full night with the screen off.
- [ ] Two phones: invite, accept and chat.

## Permissions

| Permission | Why |
| --- | --- |
| Notifications | Android shows a ringing alarm as a notification |
| Exact alarms | To ring on the minute |
| Full-screen alarms | To appear over the lock screen |
| Do Not Disturb access | Optional, so an alarm can ring through it |

The app can open the right settings page, but only the person can allow these. It reads
the real state from Android and doesn't say an alarm is ready until it is.

Never commit EAS tokens, Android keystores, `.env` files or the Aiven certificate.
