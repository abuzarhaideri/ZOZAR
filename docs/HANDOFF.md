# Project status

As of 25 December 2026, version 1.1.0. Start here if you are picking the project up.

## Done

- The Android app, in light and dark: alarms, challenges, bedtime, commitments, circle,
  chat and streak
- The native alarm module
- The API, live on Zoho Catalyst with an Aiven PostgreSQL database
- 358 server tests, plus tests for the app's alarm rules and colour contrast
- The 51-step live check, passed against the deployed server
- On a real phone: sign-in and permissions, ringing while locked, snooze, ringing after a
  restart without unlocking, and ringing with the app swiped away

## Still to do

1. **Leave an alarm overnight** with the screen off, and check it rings in the morning.
2. **Try two phones together:** invite, accept and chat.
3. **Switch on missed alarms.** Until then a trusted person is never told. Follow
   [DEPLOYMENT.md](DEPLOYMENT.md#switch-on-missed-alarms), and only once every phone runs
   1.1.0.

## Left out on purpose

- Push notifications. Missed alarms and messages show when the app is open.
- Voice messages and photos. The server has no file storage, so the app hides them.
- Password reset. The server can't send email.
- The Play Store and iPhone.

## Worth knowing

- The database switches off when idle. If sign-in fails while `/health` works, power it on
  in the Aiven console.
- APKs built in late November 2026 can't ring. Don't share them.
- On the ringing screen the time sits to the left while the text around it is centred. It
  only affects looks.
- `users.password_reset_required` and the `claim_token_*` columns are unused. They were
  kept so that 1.1.0 needed no migration.

## Where to read next

- [ARCHITECTURE.md](ARCHITECTURE.md): how it works and why
- [DEPLOYMENT.md](DEPLOYMENT.md): the live server
- [ANDROID_RELEASE.md](../ANDROID_RELEASE.md): building the app
- [AGENTS.md](../AGENTS.md): design and code rules
