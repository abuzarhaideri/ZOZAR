# Releasing ZO-ZAR

For whoever maintains the live server and publishes the Android app. The app's own build
steps are in [ANDROID_RELEASE.md](../ANDROID_RELEASE.md).

| | |
| --- | --- |
| Server | https://zozar-api-50047090742.development.catalystappsail.in |
| Is it up? | `/health` answers `{"ok":true}` |
| Where it runs | Zoho Catalyst, project ZOZAR, AppSail service `zozar-api` |
| Database | Aiven for PostgreSQL, free plan |

## Order of a release

Always update the server first, then the app. The 1.1.0 server works with older apps.

1. Merge with CI green.
2. Apply any new migration.
3. Deploy the server.
4. Run the live check.
5. Build the APK, and try it on a phone before sharing it.

Once 1.1.0 is on a phone, **don't put the older server back**. It makes the new app drop
wake confirmations it hasn't sent yet.

## Server settings

Put these in `server/.env`, which git ignores. The build copies them into the bundle, so
the bundle in `catalyst/api` holds secrets too. Git ignores it as well; never share it.

| Name | What it is |
| --- | --- |
| `DATABASE_URL` | Aiven's service URI, with `sslmode=require` |
| `DATABASE_CA_CERT` | Aiven's CA certificate in base64: `base64 -i ca.pem \| tr -d '\n'` |
| `JWT_SECRET` | At least 32 random bytes. Changing it ends everyone's current access token |
| `WORKER_TRIGGER_SECRET` | Shared secret for the scheduled job |
| `DB_POOL_MAX` | Optional. See the connection budget in [ARCHITECTURE.md](ARCHITECTURE.md) |

## Change the database

Migrations are generated from `server/src/db/schema.ts` and committed.

```bash
cd server
npm run db:generate -- --name=what_changed
npm run db:migrate:local     # uses server/.env, so check which database that is
```

## Deploy the server

You need the Catalyst CLI, signed in, and this folder linked to the ZOZAR project.

```bash
(cd server && npm ci)
./scripts/build-catalyst.sh
catalyst deploy --only appsail:zozar-api
```

The build replaces `catalyst/api`. Copy that folder somewhere private first if you want to
be able to go back.

Catalyst reports most startup failures as "check the startup command or port". Run the
bundle yourself to see the real error:

```bash
cd catalyst/api && node index.js
```

## Check the live server

```bash
API_URL=https://zozar-api-50047090742.development.catalystappsail.in \
  node scripts/e2e-live.mjs
```

This creates three `e2e-…@example.com` accounts in the live database, uses them, and
removes what they made. The accounts stay, because the API can't delete an account.

Leave `RUN_WORKER` unset. It runs the scheduled job for **every** account.

## Switch on missed alarms

Not done yet. Until it is, a trusted person is never told about a missed alarm.

**Do this only when every phone with an alarm runs 1.1.0.** Older versions don't report
that an alarm was answered, so their owners would be shown as having slept through.

1. In the Catalyst console, check that no schedule already calls the server.
2. Create one that runs every 5 minutes:
   - Method: `POST`
   - Address: the server address followed by `/internal/run-worker`
   - Header: `X-Worker-Secret`, set to `WORKER_TRIGGER_SECRET`
3. Look at the first run. It should answer 200 with `"ok": true`.
4. Test it with two phones: link an alarm to a trusted person, let it ring unanswered, and
   wait for the grace period plus five minutes.

## If something is wrong

| What you see | Likely cause |
| --- | --- |
| `/health` works but nobody can sign in | Aiven switched the database off. Power it on in the Aiven console |
| `/health` doesn't answer | The server didn't start. Run the bundle yourself, then read the Catalyst logs |
| "too many connections" | See the connection budget. Lower `DB_POOL_MAX` |
| `/internal/run-worker` gives 404 | The secret is missing or doesn't match |
| `/internal/run-worker` gives 500 | One task failed. The response and the logs name it |
| Uploads give 503 | Expected. There is no file storage |

## Protecting `main`

Changes reach `main` by pull request. These CI jobs should be required: **Server tests**,
**Catalyst bundle** and **App typecheck**.

Merging does not deploy the server. It only republishes the preview page, when something
in `demo/` changed.
