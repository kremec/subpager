# subpager app

Private pager history and Expo push notifications with Firebase anonymous Auth and Firestore. Firestore is the only backend database. The receiver uploads decoded calls from a filesystem outbox and sends alerts without waiting for location or SPIN matching. The app keeps a SQLite cache for offline reading.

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

`firestore.rules` permits a device to read its own approval. Only approved devices can read events and linked reports or register their own Expo token. Clients can update their own push token, `androidPagerRows`, `disabledRegions` and the boolean `showTestEvents` and `showVajaEvents` preferences; they cannot change approval or labels, write events or access the private RIC catalog or jobs. All dispatch regions (ReCO) are enabled by default, including Unassigned for units without a known region. Disabling a region hides its unit rows in the feed, search, shared text and notification titles. Calls with no selected units disappear. The two content switches apply across all selected regions and default to enabled. Disabling one hides events whose text contains `test` or `vaja`, respectively, without regard to case, and excludes the device from matching push notifications, including queued sends. Confirmed preferences are cached for offline history. The receiver uses the official Firebase Admin SDK with a private service account. See the receiver README for configuration.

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

The receiver resolves unit names from its private Firestore catalog and saves the matching `unitName` with each reception. The app caches only the names it receives with events and displays the RIC when a name is missing.

Receivers share private `eventJobs` for location extraction and matching, and a three-day SPIN catalog in `spinEvents`. The app reads neither collection. Corrections arrive through `pagerEvents`, and the embedded reports remain in history after the catalog entries expire.

See the [pager event migration](https://github.com/kremec/subpager/blob/0b6a122e301c40101ace0c8b33349b6b0372840e/server/README.md#pager-event-migration) if your installation still uses `messages`.

Location extraction uses OpenAI Responses with `gpt-6-luna`, no reasoning and structured output containing an exact substring of the pager text or null. Set `OPENAI_API_KEY` in the receiver ignored `.env`. API billing is separate from ChatGPT subscriptions. Extraction does not delay the initial feed or push. Completed results update canonical events without sending another alert.

Underlined location text opens Google Maps with Slovenia as context. Extraction does not verify coordinates or guarantee a correct Maps result. Event rows do not open a detail screen. Times use the phone timezone, day/month/year and a 24-hour clock. Connection errors appear as toasts.

## Push delivery

The receiver sends alerts through Expo after saving the event. Alerts expire after five minutes. There is no durable push queue: a failed send can leave a call in the feed without a notification.

Firebase Cloud Messaging remains the Android push transport. Keep `google-services.json` and the EAS FCM v1 credential. Android packages remain `com.subbyte.subpager` and `com.subbyte.subpager.dev`. iOS needs Apple signing and APNs credentials. Notification taps open the feed.

iOS requests standard notification permission. All alerts use Time Sensitive notifications with the default sound. They can break through Focus if allowed, but do not override silent mode.

Deploy the receiver before releasing the app. Each device refreshes its Expo token and Android row support when the app returns to the foreground. Android uses the same wrapping layout for the first alert and updates. The iOS content extension displays the unit lines above the message when any pager alert is expanded; it requires its own provisioning profile.

## Migration and rollback

The original Firebase checkpoints are app `1cac205` and receiver `39829c3`. The final Convex checkpoints are app `def4ee6` and receiver `6462a62`. The temporary migration archives were removed after verifying Firestore.

On 2026-10-09, all 22 events, 14 completed locations, original Firebase approvals and device tokens were imported into Firestore and checked against the migration archive. No notification or model jobs were created. Server SQLite remains removed. The receiver outbox holds only unacknowledged receptions and removes them after Firestore confirms ingestion.

A subsequent atomic migration restored the original event IDs `1–22` and remapped duplicate references while preserving all event fields and locations. New events and push jobs now use Firestore automatic document IDs without counters; location jobs reuse event IDs. The Convex project and temporary migration archives have been deleted. The two original device labels were recovered from thread history and restored. Approval and token records were then merged into `users/{uid}`, and the deployed rules now use that collection. Older app bundles that read `members` and `devices` require an update.

## Internal releases

Put optional, plain-text release notes in the body of the `feat: vX.Y.Z` version commit. The same text appears on GitHub and in the update dialog. Leave the body empty for a version-only prompt.

Push app changes to `main` to build Android and iOS with EAS. GitHub Releases hosts only `update.json`, with the version, build numbers and EAS links. Anyone can use these links to download the APK and IPA, including the registered device IDs in the IPA. Only registered iPhones can install it.

On pushes, EAS repacks a compatible internal production APK with the new JavaScript, assets and version. If there is no native fingerprint match or the repack fails, EAS builds a fresh APK. iOS always builds from source. A normal manual release forces fresh builds.

To test Android without building iOS or publishing a release, run `eas workflow:run .eas/workflows/release.yml --ref <git-ref> -F test_android=true`. This still signs a production APK and increments the remote build number. If the first run builds from source, repeat it on the same ref to test repacking. Verify that the repack job succeeded, the APK installs over the previous version, and Firebase and the update feed work.

1. Create a [fine-grained GitHub token](https://github.com/settings/personal-access-tokens/new) scoped to the release repositories with **Contents: Read and write**. Save it as `RELEASE_TOKEN` (Secret) in each EAS project's **preview** environment. Only the publish job uses it. Renew it before expiry.
2. Connect GitHub in EAS (root: `app/`) and allow unauthenticated internal builds. Keep the existing Android keystore.
3. Join the Apple Developer Program, run `eas device:create` for each iPhone, then `eas credentials:configure-build -p ios -e production` for `com.subbyte.subpager` and `eas credentials:configure-build -p android -e production`. Keep Firebase/FCM, configure the Apple push key and include the same devices in the separate `com.subbyte.subpager.pager-notification-content` profile.
4. Share the [EAS install link](https://docs.expo.dev/build/internal-distribution/) for the first install. The app checks for updates on launch. Replacing a Play install clears local data and requires [new device approval](#firebase-setup).

Use `X.Y.Z` and integer EAS build counters. For a new iPhone, run `eas device:create`, then `eas build:resign -p ios -e production` with all devices selected. Send the new install link to that friend. For annual renewal, refresh Ad Hoc profiles with `eas credentials -p ios`, rebuild and update before expiry. For lockfile-only changes or if [downloads expire](https://expo.dev/security), rerun the release from GitHub after this workflow has reached `main`:

```sh
git fetch origin main
eas workflow:run .eas/workflows/release.yml --ref origin/main
```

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
