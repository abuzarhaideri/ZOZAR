# ZO-ZAR architecture

How the app and server fit together, and why. Current as of version 1.1.0, December 2026.

## Overview

| Part | Choice |
| --- | --- |
| App | Expo SDK 57 for Android, in `src/` |
| Alarms | `modules/zo-zar-exact-alarm`, a native Kotlin module in this repository |
| API | One Node 22 process running Hono, on Zoho Catalyst AppSail (service `zozar-api`) |
| Database | Aiven for PostgreSQL, free plan, through Drizzle with committed SQL migrations |
| Sign-in | Built here: scrypt, short-lived JWTs, rotating refresh tokens |
| Scheduled work | `POST /internal/run-worker`, called by a scheduler outside the repository |
| App builds | EAS Build, `preview` profile, installable APK |

There is no push provider, no file storage and no WebSocket. The sections below say what
that means for people using the app.

## The phone owns the alarm

The server never makes a phone ring. The app hands each alarm to the native module, which
uses `AlarmManager.setAlarmClock()`. From then on the alarm needs neither the network nor
the app's JavaScript.

- A foreground service plays the sound, and an activity shows over the lock screen.
- Alarms are set again after a restart, and can ring before the phone is first unlocked.
- Ring, snooze and "awake" events are stored on the phone, then sent to the server. If the
  phone is offline they wait, and the server accepts them for up to 30 days.

The server keeps the plans, the record of each morning, the circle and the messages. It
needs them so that other phones can see them.

Without `EXPO_PUBLIC_API_URL` the app uses an on-device store instead of the API. Alarms
still work, but nobody else can be reached.

## The server

The API is one long-lived process. AppSail runs at most five instances, ends a request
after 30 seconds, and stops idle instances. An instance has ten seconds to start
listening, so nothing slow runs at startup.

Catalyst does not install or build anything. `scripts/build-catalyst.sh` produces a bundle
that is ready to run, and CI starts that bundle on every pull request.

### The 20-connection budget

Aiven's free plan allows 20 connections and has no PgBouncer. Each instance serves many
requests at once, so it gets a small pool rather than a single connection.

| Use | Connections |
| --- | --- |
| API: 5 instances with a pool of 3 | 15 |
| Migrations, `psql` and Aiven's own management | 5 |
| **Total** | **20** |

`DB_POOL_MAX` changes the pool size. Re-check this table before raising it.

The free plan has no fixed IP addresses, so the database can't be limited to known
callers. Its protection is TLS, checked against Aiven's own CA certificate, plus the
password. The server refuses to start using the database in production without that
certificate.

Aiven switches an idle free database off. While it is off its address doesn't resolve, so
every sign-in fails even though `/health` still answers. `/health` leaves the database out
on purpose: it shows whether the server itself is up.

### Scheduled work

`POST /internal/run-worker` does everything that no request triggers:

- queues the next ring of each repeating alarm
- marks an alarm missed when its grace period ends with no answer, and records it for the
  trusted person if the alarm has one
- clears out what has expired

It only follows accounts with a phone that is signed in and has been heard from in the last
seven days. Otherwise someone who uninstalled the app would be reported as asleep every
morning.

The route needs a shared secret in `X-Worker-Secret` and does not exist until
`WORKER_TRIGGER_SECRET` is set. It answers 500 if any task failed, so the scheduler can
see it. Running it twice is safe.

Catalyst schedules can't be declared in the repository. Until one is created, **no alarm
is ever marked missed**. See [DEPLOYMENT.md](DEPLOYMENT.md).

### Updates between phones

Screens ask for changes while they are open: every 5 seconds in a chat, and every 30
seconds on People and for missed alarms. Nothing reaches a phone while the app is closed.

The code that decides when to notify someone is complete and tested, but its notifier
only records what it would have sent. Adding a push provider means writing one
`Notifier` in `server/src/lib/push.ts`.

### Files

Voice messages and photos need file storage, which was not rebuilt after the move to
Catalyst. The upload routes answer 503 and the app hides those features. Adding storage
means writing one `MediaStorage` in `server/src/lib/storage.ts`.

## Sign-in

- Passwords are hashed with scrypt from `node:crypto` (N=2^14, r=8, p=1, 32-byte salt). It
  needs no native package. The settings are stored in each hash, so they can be raised
  later.
- Access tokens are JWTs that last 15 minutes and stay in memory.
- Refresh tokens are random. The server stores only a SHA-256 hash and replaces the token
  on every use. The phone keeps its copy in secure storage. A session ends after 60 days
  without use.
- Using an old refresh token signs out every token that descends from the same sign-in.
  The exception is a lost reply: within 60 seconds, or while no newer token has been used,
  the old one is exchanged once more.

There is no password reset, because the server can't send email.

## Permissions

Every rule about who may see or change what is a pure function in
`server/src/domain/authz.ts`, with its own tests. Routes ask it for a decision and never
write their own check.

- Commitments, alarms and mornings belong to their owner. A trusted person sees only that
  an alarm linked to them was missed.
- Either side of an invitation can see it, only the person invited can accept it, and
  either side can end it.
- Only the people in a chat can read it or write to it.
- Someone else's profile shows a name and photo at most, and only once connected.

People with no part in something get a 404, so they can't learn that it exists.

## Earlier versions

The backend began on Appwrite and was then rewritten for AWS Lambda. The AWS version was
never put into service. In late 2026 the same Hono app moved to Catalyst, and Firebase was
removed with the last of the AWS code. Some comments in `server/` still explain a choice
by comparing it with Lambda.
