# ZO-ZAR

[![CI](https://github.com/abuzarhaideri/ZOZAR/actions/workflows/ci.yml/badge.svg)](https://github.com/abuzarhaideri/ZOZAR/actions/workflows/ci.yml)
![Version 1.1.0](https://img.shields.io/badge/version-1.1.0-E7BB72)
![Android](https://img.shields.io/badge/platform-Android-E7BB72)
![Expo SDK 57](https://img.shields.io/badge/Expo-SDK%2057-1C1C19)
![Tests](https://img.shields.io/badge/server%20tests-358%20passing-2D5E2A)

**An Android alarm for people who sleep through alarms.** It rings over the lock screen
and keeps ringing until you solve a short challenge. You can also choose someone you
trust, so that sleeping through an alarm is no longer something only you find out about.

**[Try the interactive preview](https://abuzarhaideri.github.io/ZOZAR/)** ·
**[Download the Android app](https://github.com/abuzarhaideri/ZOZAR/releases/latest/download/zozar.apk)**

<sub>The preview is a small simulation, not the app itself. The screenshots show the app's own
screens running in a browser, with made-up people.</sub>

| Wake (dark) | Wake (light) | Bedtime | Wake streak | Practise a challenge | People |
| --- | --- | --- | --- | --- | --- |
| ![Wake tab in dark mode](docs/screenshots/wake-dark.png) | ![Wake tab in light mode](docs/screenshots/wake-light.png) | ![Bedtime screen](docs/screenshots/bedtime-dark.png) | ![Account screen with a wake streak](docs/screenshots/profile-streak-dark.png) | ![Practising a medium challenge](docs/screenshots/practice-light.png) | ![People tab](docs/screenshots/people-light.png) |

## What it does

- **Rings on time.** Alarms are set with Android's own alarm clock service by a native
  module written for this project. They ring with the phone locked and the app closed, and
  are set again after a restart.
- **Makes you prove you're awake.** Stopping an alarm means solving an Easy, Medium or
  Hard challenge. You can practise any level first.
- **Works without internet.** Alarms live on the phone. If you wake up offline, the app
  sends your confirmation when the connection returns.
- **Lets someone look out for you.** Invite a person you trust and choose them for an
  alarm. A pending invitation is never shown as protection.
- **Keeps the small things together.** Chat with your circle, a quiet bedtime screen, the
  commitments you need to be up for, and a streak of mornings you got up on time.

## Install it

You need an Android phone and a few minutes.

1. On the phone, open the
   [download link](https://github.com/abuzarhaideri/ZOZAR/releases/latest/download/zozar.apk).
   It is about 115 MB.
2. Android asks before installing an app from outside the Play Store. Allow it for the
   browser you used.
3. Create an account, then follow the permissions screen. Alarms need notifications,
   exact alarms and full-screen alarms.
4. Set an alarm a few minutes ahead and lock the phone, to see it ring before you rely
   on it.

Some phone makers stop apps in the background. If yours has a battery setting for each
app, set ZO-ZAR to unrestricted.

## Where it stands

| Area | State |
| --- | --- |
| Alarms, snooze, challenges | Working. Checked on a real phone: ringing while locked, snooze, after a restart without unlocking, and with the app swiped away |
| Accounts, invitations, chat, streak | Working on the live server |
| Telling your trusted person about a missed alarm | Built and tested, **not switched on yet**. The scheduled job that spots missed alarms has not been set up on the live server |
| Push notifications to another phone | Not included. Missed alarms and messages appear when the other person opens the app |
| Voice messages, photos, password reset | Not included |
| iPhone app, Play Store listing | Not included |

The server and database run on free plans. The database switches itself off after a long
quiet spell, and signing in fails until it is switched back on. Alarms already on a phone
still ring.

## Design

The visual direction is **Hearth**: an alarm should feel like a familiar object beside the
bed. Night is a dark olive-charcoal, day a warm limestone, and gold is kept for the main
action and the current selection.

- **The dial is a real clock face.** Its gold arc runs from now to the alarm, so you can
  see how long you have. Tap it to edit, or turn it to change the time in five-minute
  steps.
- **Accessible.** All 56 foreground and background pairs are checked for contrast in CI.
  Gestures have a TalkBack equivalent, Reduce Motion is respected, and times follow the
  phone's 12- or 24-hour setting.
- **Light and dark.** One tap in the header switches. A long press follows the phone again.

## How it works

```mermaid
flowchart LR
  subgraph Phone["Your phone"]
    App["Expo app<br/>React Native"]
    Alarm["Native alarm module<br/>Kotlin, AlarmManager"]
  end
  subgraph Catalyst["Zoho Catalyst AppSail"]
    API["API<br/>Hono, Node 22"]
  end
  DB[("Aiven<br/>PostgreSQL")]
  Friend["Trusted person's phone"]
  Cron["Scheduled job<br/>not set up yet"]

  App <--> Alarm
  App <-->|HTTPS| API <--> DB
  Friend <-->|HTTPS| API
  Cron -.-> API
```

The phone owns the alarm. The server never makes a phone ring. It keeps the alarms, the
circle, the messages and the record of each morning, so that another phone can see them.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the choices. A few worth reading
about:

- **A budget of 20 database connections.** The free PostgreSQL plan allows no more, so the
  server runs at most five instances with three connections each, which leaves five free.
- **Sign-in built from scratch.** Passwords are hashed with scrypt. Access tokens last 15
  minutes. Refresh tokens are stored hashed and replaced on every use, and reusing an old
  one signs out that whole session.
- **Permissions in one place.** Every rule about who may see what is a pure function in
  `server/src/domain/authz.ts`. Strangers get a 404, so they can't learn that something
  exists.
- **Time zones done properly.** A 7:00 alarm stays at 7:00 local time when the clocks
  change.

## Run it yourself

### App

```bash
npm install
npx expo start --go
```

Expo Go does not include the alarm module, so alarms can't ring there. For those, build
an app you can install:

```bash
npx eas-cli build --platform android --profile preview
```

Without `EXPO_PUBLIC_API_URL`, the app keeps everything on the phone. To use a server, put
its address in `.env.local`.

### Server

The tests empty the database they use, so never point `DATABASE_URL` at a real one.

```bash
cd server
npm install
docker run -d --name zozar-pg -e POSTGRES_USER=zozar -e POSTGRES_PASSWORD=zozar \
  -e POSTGRES_DB=zozar_test -p 5432:5432 postgres:17-alpine

export DATABASE_URL='postgres://zozar:zozar@localhost:5432/zozar_test?sslmode=disable'
export JWT_SECRET="$(openssl rand -base64 48)"
npm test
```

### Checks

```bash
npm run typecheck
npm run test:alarms
npm run verify:contrast
```

CI runs these on every pull request. It also runs the server tests against a real
PostgreSQL 17, and builds and starts the bundle that gets deployed.

## What's where

```
src/        The app. Screens are in src/app/, colours in src/constants/theme.ts.
modules/    The native Android alarm module, in Kotlin.
server/     The API, its database schema and its tests. A separate npm project.
tests/      Tests for the app's alarm rules.
scripts/    Server bundle, live server check and contrast check.
demo/       The interactive preview published on GitHub Pages.
docs/       Architecture, deployment and project status.
```

## Licence

Copyright © 2026 Abuzar Haideri. All rights reserved. The source is public to read;
reusing it requires permission. See [LICENSE](LICENSE).
