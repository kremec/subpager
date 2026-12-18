# subpager app

Private pager history and Expo push notifications with Firebase anonymous Auth and Firestore. Firestore is the only backend database. The receiver uploads decoded calls from a small filesystem outbox and handles durable push and location jobs independently. The app keeps a SQLite cache for offline reading.

## Install and check

```sh
bun install # from the repository root
cd app
bun --check
bunx --no-install oxlint src
bunx --no-install oxfmt --check
bunx expo-doctor@latest
```

App routes in `src/app/` delegate to screens in `src/screens/`. Shared UI lives in `src/components/ui/`, Zustand stores in `src/stores/`, and push registration in `src/notifications/`. Firebase Auth persists the anonymous account in AsyncStorage. Zustand persists confirmed preferences and the approved UID in `subpager.settings`. Drizzle stores events and the sync cursor in `subpager-events.db`.

After changing `src/db/schema.ts`, run `bunx --no-install drizzle-kit generate --name <name>` from `app/` and check in the generated files under `drizzle/`. The bootstrap hook runs migrations before reading cached approval. Bun applies the same Drizzle patch as Subcycle and Subsocial to release one-time SQLite statements.

Reuse Metro only if it serves the correct checkout and environment. Otherwise, start a temporary server on a free port and stop it after testing. Native dependency and permission changes require a new native build. Subpager blocks external storage read/write permissions.

EAS uses the uploaded `google-services.json` when present so local and cloud builds use the same Firebase client file for fingerprinting.

The UI components and Expo UI slider patch match Subcycle and Subsocial. LegendList uses its default scroll anchoring.

## Firebase setup

The project is `subpager-subbyte`, with the default Firestore database in `europe-west3`. Enable anonymous Firebase Auth. The public client options come from the matching Android package in `google-services.json`, provided locally or through the EAS `GOOGLE_SERVICES_JSON` file variable. Keep service account credentials outside source control and mobile builds.

Deploy rules and indexes from the repository root after signing into the Firebase CLI:

```sh
bunx firebase-tools deploy --only firestore --project subpager-subbyte
```

`firestore.rules` permits a device to read its own approval. Only approved devices can read events and linked reports or register their own Expo token. Clients can update their own push token, the `androidPagerRows` and `iosPagerAlerts` capabilities, `disabledRegions` and the boolean `showTestEvents` and `showVajaEvents` preferences; they cannot change approval or labels, write events or access the private RIC catalog or jobs. All dispatch regions (ReCO) are enabled by default, including Unassigned for units without a known region. Disabling a region hides its unit rows in the feed, search, shared text and notification titles. Calls with no selected units disappear. The two content switches apply across all selected regions and default to enabled. Disabling one hides events whose text contains `test` or `vaja`, respectively, without regard to case, and excludes the device from matching push notifications, including queued sends. Confirmed preferences are cached for offline history. The receiver uses the official Firebase Admin SDK with a private service account. See the receiver README for configuration.

The app creates an anonymous account and displays its ID in onboarding and settings. Run these commands from `../server/`:

```sh
bun run member:approve FIREBASE_DEVICE_ID
bun run member:list
bun run member:revoke FIREBASE_DEVICE_ID
```

User approval, labels and push tokens share `users/{uid}` as `approved`, `label` and `expoPushToken`. Existing Firebase identities retain their ID. Convex identities do not grant Firebase access. Reinstalling or clearing app data can require a new approval.

Only the server can grant access. A returning device can open cached history offline if its Firebase UID matches the saved approval. On revocation the app removes offline approval before clearing history and dismissing notifications. A new approval clears the previous owner's rows first.

## History and locations

One listener reads `pagerEvents`. The first sync downloads the full feed. Later connections resume from the last Firestore timestamp, including ties. SQLite saves the changed `events` rows and the `sync_state` cursor in one transaction. Each event includes its receptions, location and optional public SPIN report. The listener pauses in the background. Use the receiver's `event:delete` command so offline devices receive deletion markers.

The feed shows the oldest reception first within each event and sorts events by their latest visible reception. Search matches event text, RICs, unit names and SPIN reports without case or accent differences.

This version starts with a fresh cache. Clear app data or reinstall to remove previous database files; a new anonymous account needs approval.

The receiver resolves unit names from its private Firestore catalog and saves the matching `unitName` with each reception. The app caches only the names it receives with events and displays the RIC when a name is missing.

The receiver transaction saves each event and queues private `pushJobs` and `locationJobs`. Push jobs contain up to 100 recipients with separate ticket and retry state. A shared users listener avoids rereading the device roster per event. Separate listeners process jobs without repeated polling reads. The receiver must be running to finish background work. Durable retry times and leases allow recovery after restart. The receiver has no SQLite database, HTTP API, domain or tunnel.

See the [pager event migration](../server/README.md#pager-event-migration) before updating the app and receivers.

Location extraction uses OpenAI Responses with `gpt-6-luna`, no reasoning and structured output containing an exact substring of the pager text or null. Set `OPENAI_API_KEY` in the receiver ignored `.env`. API billing is separate from ChatGPT subscriptions. Extraction does not delay the initial feed or push. Completed results update canonical events without sending another alert.

Underlined location text opens Google Maps with Slovenia as context. Extraction does not verify coordinates or guarantee a correct Maps result. Event rows do not open a detail screen. Times use the phone timezone, day/month/year and a 24-hour clock. Connection errors appear as toasts.

## Push delivery

The receiver sends through Expo, stores tickets, checks delayed receipts and conditionally clears invalid tokens. It retries transient errors and expires stale sends. Importing history creates no push or model jobs. A process crash between provider acceptance and the first database acknowledgement can repeat a request. Provider receipts do not prove that a phone displayed or sounded an alert.

Firebase Cloud Messaging remains the Android push transport. Keep `google-services.json` and the EAS FCM v1 credential. Android packages remain `com.subbyte.subpager` and `com.subbyte.subpager.dev`. iOS needs Apple signing and APNs credentials. Notification taps open the feed.

iOS pager calls use Time Sensitive notifications. To enable Critical Alerts, first obtain [Apple’s entitlement](https://developer.apple.com/documentation/usernotifications/unauthorizationoptions/criticalalert) for the app ID, then set `IOS_CRITICAL_ALERTS=1` in the build environment and rebuild with the updated signing profile. The app asks for standard notification permission first. Declining Critical Alerts keeps Time Sensitive delivery. TEST, VAJA and receiver status notifications use ordinary alerts.

Deploy the updated Firestore rules before releasing the app. Each device registers its supported delivery mode with its Expo token and refreshes it when the app returns to the foreground. The iOS content extension displays one heading per unit when a grouped notification is expanded; it requires its own provisioning profile.

## Migration and rollback

The original Firebase checkpoints are app `1cac205` and receiver `39829c3`. The final Convex checkpoints are app `def4ee6` and receiver `6462a62`. The temporary migration archives were removed after verifying Firestore.

On 2026-10-09, all 22 events, 14 completed locations, original Firebase approvals and device tokens were imported into Firestore and checked against the migration archive. No notification or model jobs were created. Server SQLite remains removed. The receiver outbox holds only unacknowledged receptions and removes them after Firestore confirms ingestion.

A subsequent atomic migration restored the original event IDs `1–22` and remapped duplicate references while preserving all event fields and locations. New events and push jobs now use Firestore automatic document IDs without counters; location jobs reuse event IDs. The Convex project and temporary migration archives have been deleted. The two original device labels were recovered from thread history and restored. Approval and token records were then merged into `users/{uid}`, and the deployed rules now use that collection. Older app bundles that read `members` and `devices` require an update.

## Google Play internal releases

The release flow is `main` push with app, shared code, or root build configuration changes → production Android AAB build → submission to Google Play's `internal` track. Server-only and documentation-only changes do not trigger releases. The root `bun.lock` is shared, so a change to it alone does not trigger a build. Use the manual release command below for app dependency updates that only change the lockfile.

The build profile's name and EAS Update channel are `production`; the Play destination is still internal testing. The `preview` profile creates an APK for direct installation and must not be used for Play submission. Remote versioning and `autoIncrement` give each production build a new Android version code. [Expo Android submission](https://docs.expo.dev/submit/android/).

Configured and checked on 2026-10-08:

- EAS has the default `Subpager Android` upload keystore for `com.subbyte.subpager`.
- The Google Play Android Developer API is enabled in GCP project `subpager`.
- `play-console-service-account@subpager.iam.gserviceaccount.com` is active in Play Console with access to Subpager and the submission permissions. Its key is assigned to EAS's Play Store Submissions slot. The local file is `./subpager-873873498300.json`, excluded by both `.gitignore` and `.easignore`. It is separate from the Firebase client config and FCM key. [Expo's service-account guide](https://github.com/expo/fyi/blob/main/creating-google-service-account.md).
- [Subpager's EAS GitHub settings](https://expo.dev/accounts/subbyte/projects/subpager/github) uses `kremec/subpager`, with `app` as its base directory. The Expo GitHub App installation must also include this repository so push events reach EAS. The release workflow passes EAS validation.

Before the first release:

1. Commit changes on `develop`, then merge the reviewed release to `main` and push. This runs the release workflow. [GitHub workflow setup](https://docs.expo.dev/eas/workflows/get-started/).
2. If version codes already exist in Play, initialize the remote version with `eas build:version:set --platform android --profile production` before building. If Play already has an uploaded binary, confirm that its upload certificate matches the EAS keystore.
3. In Play Console → Testing → Internal testing, add your testers and share the opt-in link. Complete any Play setup tasks required for the release. EAS submits the bundle; check the Play release status and installation separately. Current Expo documentation supports the first internal submission through EAS; a manual first upload is optional.

To build manually and inspect the result before submitting:

```sh
bun run eas:build
bun run eas:submit
```

The submit command lets you select the intended build. For a single command, use `eas build --platform android --profile production --auto-submit`. The GitHub workflow passes its `build_id` to the submit job.

The existing Android signing, Play submission, FCM credentials and Firebase client file variable remain attached to the same EAS project. The sync optimizations were published as Android version code 5 to Play internal testing before the monorepo migration. Repository checks are separate from phone acceptance checks.

## End-to-end acceptance checks

These require an explicitly approved cloud setup and an installed phone build. They have not been performed by the code checks. Use neutral test content for transport checks; do not insert test events into live pager history.

- Open an unapproved installation. Confirm its UID is stable after restarting and history stays blocked. Approve the UID and confirm history and notification registration become available without signing in.
- Receive a real call while the app is open, locked and closed. Compare event content, time and RIC with the receiver. Tap an alert and confirm the feed loads.
- Confirm alerts arrive for all RICs and that their title shows the RIC and reception time, with received content in the body.
- Disable notification permission and resume. Confirm the device token becomes null while history keeps syncing. Enable permission, resume and confirm new alerts resume without replaying old ones.
- Open a previously approved app without internet. Confirm its last synced feed remains readable. Restore internet and confirm the feed updates.
- Disconnect the receiver from the internet. Confirm receptions remain in its disk outbox, then upload after reconnecting without a burst of delayed notifications.
- Revoke the UID. Confirm cloud reads and new sends stop, and the app removes displayed history and notifications.
- Clear app data or install on another phone. Confirm the new UID has no access before manual approval.

Type, lint and dependency checks do not prove deployed rules, cloud permissions, signing, store submission, physical-device behavior or push delivery.

## SPIN reports

The feed reads the optional `spinEvent` on each pager event, including offline. A report shows the municipality (or the incident title when unavailable), incident time and narrative. Expand it to see the SPIN link and approximate map position. Corrections and removals arrive through the same feed.

Reports without a narrative show a static municipality and incident time header with the same link footer below. Once a narrative arrives, the header becomes collapsible and the footer appears when expanded.
