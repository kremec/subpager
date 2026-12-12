# Subpager server

Receive Slovenian POCSAG pages with a Nooelec NESDR SMArt. This Bun/TypeScript process decodes radio pages, keeps unsent pages in a small filesystem outbox and commits them to Firestore. Firebase Auth provides anonymous identities. Firestore owns message history, device approval and durable push/location jobs; this process uploads messages and handles those jobs independently. There is no receiver database or HTTP API. `rtl_fm` demodulates FM and pinned `multimon-ng 1.6.1` decodes POCSAG. Runtime dependencies are the Firebase Admin SDK and `fast-xml-parser` for validated RSS parsing.

## Branches

Use `develop` for active changes and `main` for reviewed releases. The previous SQLite/Firebase receiver is preserved at commit `39829c3`; the temporary migration archives were deleted after verifying Firestore.

## Physical setup

Connect the antenna cable's SMA connector to the receiver, finger-tight, then plug the receiver into USB. Use the telescopic whip upright near a window, with its entire length above the bottom frame. Put the magnetic base on a metal tray or similar surface and keep it away from computer, power and network cables.

Start with approximately 43 cm of whip above the base. This is a quarter wavelength at 173.250 MHz, a starting point rather than a proven optimum. Use the telescopic antenna rather than the bundled fixed 433 MHz/UHF rods. Automatic gain and 0 PPM are the baseline. Change gain, placement or filtering only using comparable real transmissions.

The [University of Ljubljana receiver study](https://www.lait.fe.uni-lj.si/gradiva/dk/lab/ZARE-rupnik-2020.pdf) documents ZA-RE paging at 173.250 MHz using POCSAG1200. One receiver captures reachable transmitters, not every national call.

## Install and run

Install [Bun](https://bun.sh/docs/installation), then run from this directory:

```sh
bun install
bun run setup
bun run doctor
bun run start
```

`bun run setup` selects `scripts/setup.sh` on macOS/Linux or `scripts/setup.ps1` on Windows. Setup installs the native tools and creates ignored `config.json` if absent. It preserves an existing config. Doctor checks dependencies and a finite USB I/Q capture; it cannot prove pager coverage. Stop the listener before any other command uses the dongle.

On macOS, install Homebrew and Apple command line tools first. Setup installs Homebrew `librtlsdr` and builds the pinned decoder as `bin/multimon-ng-1.6.1`. On Debian/Ubuntu, setup installs the receiver and build packages with apt. For non-root USB permissions, run `bun run setup:usb`, then unplug/replug the receiver. If Linux's DVB driver owns the dongle, follow the [Nooelec Ubuntu guide](https://www.nooelec.com/store/downloads/dl/file/id/72/product/0/nesdr_installation_manual_for_ubuntu.pdf). Do not run the server as root.

On Windows x64, setup downloads and checks the official decoder archive. Install RTL-SDR separately with `pacman -S --needed mingw-w64-ucrt-x86_64-rtl-sdr` in MSYS2 UCRT64. Use [Zadig through Nooelec's guide](https://www.nooelec.com/store/qs) to bind only the NESDR interface to WinUSB. Set `radio.rtlFmPath` to `C:/msys64/ucrt64/bin/rtl_fm.exe` and `radio.multimonPath` to the absolute `bin/multimon-ng-1.6.1.exe` path. Keep native DLLs with their executables. The `bin/` directory holds only the decoder executable and required DLLs, without a version marker. Windows reception has not been tested here.

## Deploy to the TV box

Edit and test on the Mac, then run from the repository root:

```sh
bun run server:deploy
ssh subpager-server
```

Deploy checks TypeScript, uploads the current working tree's server code over
SSH, and installs production dependencies from the root lockfile in a temporary
directory. It then stops the receiver, replaces the code and dependencies, and
starts the OpenRC service. Reception pauses briefly during the restart.
An upload or dependency-install failure leaves the running server unchanged.

The box keeps its `.env`, `config.json`, credentials, native tools and `data/`.
The deploy includes shared code and the app manifest and patches for Bun's workspace install. Git pushes and app releases do not deploy the receiver.
SSH defaults to the `subpager-server` entry in `~/setup/dotfiles/ssh_config`. To target another host with the same layout and OpenRC setup, run `SUBPAGER_DEPLOY_HOST=subpager-east bun run server:deploy` from the repository root. Deployment preserves each host’s local configuration and data.
Press `q` for the shell, then use `logs -f` for live output.

### Optional H616 USB recovery

`SUBPAGER_USB_RECOVERY=1` enables a USB ownership retry before radio startup and each receiver restart. The radio children are stopped first; the main server and SPIN continue running during recovery. Helper failures are logged and normal radio retries continue.

This is specific to the tested H616 PHY1 port, `5200000.usb`, with its OHCI companion, `5200400.usb`. Bus numbers are discovered from those controllers. It only acts on a 12 Mbps Nooelec receiver or the tested `05e3:0610` hub dedicated to that receiver. An empty matching hub is eligible because fallback can prevent the SDR from enumerating at all. A healthy 480 Mbps connection, other peripherals including storage, another board, or an explicit companion assignment is left alone. This retries the observed fallback; it does not establish a permanent fix for its initial cause.

Install the standalone helper on the box as root-owned code, from the repository root:

```sh
doas install -d -o root -g root -m 755 /usr/local/lib/subpager
doas install -o root -g root -m 644 server/scripts/recover-usb.ts /usr/local/lib/subpager/recover-usb.ts
```

The trusted `/usr/local/bin/bun` and `/usr/bin/timeout` must also be root-owned. The server invokes this exact command without a shell, from `/`, with project configuration and dotenv loading disabled:

```sh
doas -n /usr/bin/timeout -s TERM -k 2 8 /usr/local/bin/bun --cwd=/ --no-env-file --config=/dev/null /usr/local/lib/subpager/recover-usb.ts
```

For a restricted doas policy, allow only that invocation, without `keepenv` or extra arguments:

```text
permit nopass subpager-server as root cmd /usr/bin/timeout args -s TERM -k 2 8 /usr/local/bin/bun --cwd=/ --no-env-file --config=/dev/null /usr/local/lib/subpager/recover-usb.ts
```

The helper restores the original root-port power policy after the ownership request. It handles termination signals and has a five-second cancellation deadline; the root-owned timeout kills a stuck helper after eight seconds plus a two-second grace period. A forced kill cannot guarantee power-policy restoration. An error is logged, and receiver startup waits for the helper process to exit.

Set `SUBPAGER_USB_RECOVERY=1` in the box's existing `.env` and deploy the server to activate it. Activation requires the normal service restart. Leave the SDR in the separately powered hub. The helper remains outside the writable checkout and must be updated explicitly when its implementation changes.

## Configuration and commands

`bun run init` creates config without installing anything. Set `SUBPAGER_CONFIG` to select a config file; it defaults to `./config.json`. Paths are relative to the config file; executable names without a slash use PATH. `radio.frequencyHz` defaults to `173250000`, `gain` to `"auto"`, and `ppm` to `0`. There is no squelch or de-emphasis. The frequency offset printed by rtl_fm is its internal center-spike avoidance, not a reason to change the configured channel.

```sh
SUBPAGER_CONFIG=/path/config.json bun run start # macOS/Linux
bun run start:sync                             # sync and monitor other receivers without a radio
bun run record /tmp/page.wav 60
bun run replay /tmp/page.wav
bun run calibrate 120                          # manual gain comparison
bun run member:approve DEVICE_UID "Name"
bun run member:revoke DEVICE_UID
bun run member:list
bun run ric:sync /path/ric-units.json            # replace cloud RIC mappings and refresh event names and regions
bun run ric:refresh-events                      # refresh event names and regions from the existing Firebase catalog
bun run message:delete MESSAGE_ID              # remove a pager from synced history
```

Use `message:delete` instead of hard-deleting a Firestore message. It preserves the original message payload and envelope with `deleted: true` and a fresh `updatedAt`, clears location/SPIN annotations, and deletes location, SPIN and active push jobs in one transaction. Apps supporting deletion markers remove the cached row when they receive it, including after being offline; older app bundles still display the original message. Retain deletion markers so long-offline phones can catch up. Already sent notifications cannot be recalled.

Arguments are positional: `record [output] [seconds]`, `calibrate [seconds] [report]`, `replay FILE` and `ric:sync FILE`. Record defaults to `./data/manual.wav` for 60 seconds; calibrate defaults to 120 seconds per gain and `./data/gain-survey.json`. In PowerShell, select config with `$env:SUBPAGER_CONFIG = "C:/path/config.json"`, then run the same package script. Record and calibrate need exclusive USB access. Replay uses the installed native decoder without USB and prints raw decoded pages. It does not queue or upload pages and sends no alerts. WAV input must be PCM16 mono at 22050 Hz. Manual captures refuse to overwrite existing paths and need manual cleanup. Gain surveys cannot rank gains from silence or unequal traffic. Automated tests create their own temporary inputs.

## Running manually on this MacBook

Reconnect the receiver and antenna, then open Terminal:

```sh
cd ~/Projects/prod/subpager/server
bun run start
```

Keep that terminal open. Startup shows `Subpager Firestore`, followed by `Receiver PCM resumed`; the second line confirms that audio samples arrived. Received calls print their message ID and RIC. Stop with Ctrl+C before disconnecting the receiver/antenna or running doctor, record or calibrate. Reconnect and run the same start command when ready. Config changes require a restart. There is no local listener to probe; use the receiver's terminal output.

This MacBook currently has AC system sleep disabled, so `bun run start` is enough while plugged in with the lid open. If the power settings change, or you need to prevent idle sleep on battery, use temporary idle-sleep prevention:

```sh
caffeinate -i bun run start
```

macOS's built-in [caffeinate](https://github.com/apple-oss-distributions/PowerManagement/blob/main/caffeinate/caffeinate.8) prevents idle system sleep only while that command runs. The display can turn off and lock. Keep the lid open; closing it or choosing Sleep can stop reception. Ctrl+C stops the server and its sleep-prevention wrapper. No service, login item, automatic startup or permanent power setting is installed.

The receiver watchdog restarts its native processes after 30 seconds without PCM while the server is running. Quiet traffic alone is not a failure: audio samples continue on an idle channel. Missed transmissions while stopped, asleep or disconnected cannot be recovered.

## Outbox and recordings

Each reception gets a locally generated Firestore automatic document ID before it is written to `outbox`, default `./data/outbox`. The receiver writes one private JSON file per unsent page, syncs its contents, renames it atomically and syncs the directory on POSIX systems. Windows uses the file sync and atomic rename because Node cannot sync directories there. Complete temporary files left before a rename are recovered at startup. Incomplete temporary files are renamed with an `.incomplete` suffix and their paths are logged. Their bytes are retained without blocking reception or valid queued uploads. A storage failure stops reception with an error.

Uploads use batches of at most 100 pages, ordered by reception time with document ID ties. One upload runs at a time. Each file is deleted as soon as Firestore acknowledges its page, so an interrupted batch resumes at the first unacknowledged page. A connection failure, lost acknowledgement or restart retains the same document ID, so Firestore transactions can recognize retries without creating duplicate messages or notification jobs. Malformed files and conflicting source IDs are renamed with a `.rejected` suffix for inspection; later pages continue uploading. Upload failures back off from 15 seconds to five minutes. Shutdown waits for an upload already in flight. Run only one receiver process against an outbox. When moving computers, copy pending outbox files before starting reception on the new computer.

Matching calls share one Firestore event per Europe/Ljubljana calendar day with `receptions: [{ric, time}]`, ordered from oldest to newest. Matching compares against the canonical body rather than a chain of similar receptions. Long alpha messages tolerate a few decoding errors, while changed numbers and short differing instructions stay separate. A repeat for the same RIC within 60 seconds of a retained reception is treated as an echo and adds no receipt or jobs. Different RICs and later pagings remain in that day's event. The event stores no separate `ric`, `rics`, `receivedAt` or `sourceIds` fields. Outbox IDs identify new event documents; reception matching makes merged retries safe. Deleted events retain their reception history to prevent retry resurrection. Delete and unlink commands use event document IDs.

Paging sessions still produce alerts: receptions within three minutes of the session's first paging share one notification batch, while a later session can alert again. Location extraction runs once for the fixed canonical body. Later sessions refresh SPIN matching using the latest reception time and all mapped units, preserving ready paid results. The app displays the stored receptions above one message body and orders feed events by their latest visible reception.

Existing history was migrated on 2026-10-12 with the receiver stopped and a private backup saved. Original archives and receiver logs supplied all 69 RIC/time pairs. The migration merged compatible events, removed merged jobs, retained deletion markers for offline phone caches and refreshed existing SPIN jobs using the latest paging time. The one-time migration and backups are kept privately outside Git. Installed apps must update to version 0.0.7 for the reception-array schema.

Decoded-message audio recording is enabled by default. Recordings stay on the server computer in `clips.directory`, default `./data/clips`, as WAV files with adjacent JSON metadata. Each clip includes eight seconds before decoding and four seconds after; nearby calls can share a clip. Recordings have no count or storage limit and are never deleted automatically. Continuous recording is not supported. Set `clips.enabled` to `false` to disable decoded-message recording. Audio is not uploaded to Firestore. The filesystem outbox remains separate from recordings.

Server output uses UTC timestamps and severity. Received-call logs include message ID, reception time, RIC, function, type and raw content. OpenAI location-result logs include the message ID, model, request duration in milliseconds and returned JSON, before validation and Firestore persistence. Known tuner startup diagnostics are suppressed. Repeated errors print at most once every five minutes; changed failures and recovery print immediately. Control characters are escaped and log lines are bounded.

## Firebase configuration

Keep the `radio` and `clips` settings and configure the receiver's outbox and Firebase project:

```json
{
  "receiverId": "main",
  "outbox": "./data/outbox",
  "firebase": {
    "projectId": "your-firebase-project",
    "serviceAccountPath": "/private/path/receiver-service-account.json"
  }
}
```

Download a service account JSON from Firebase project settings, then store it outside Git with private file permissions. Its project must match `projectId`. Paths can be absolute or relative to `config.json`. Remove the former `database`, `api`, `convex`, `dedupeSeconds`, `pushMaxAgeSeconds` and `location` options. The receiver needs outbound internet access only, with no domain, tunnel or inbound port. Enable anonymous Firebase Auth and deploy the repository root Firestore security rules separately.

### Multiple receivers

Every computer connects directly to the same Firestore project. No primary receiver or connection between computers is required. `main` is just the default ID for existing installations.

1. Update all receivers and importers before running them together. Older writers bypass the day index. Give each host a stable, unique `receiverId` such as `east-1` or `west-1`, its own radio settings, outbox and recordings. Keep clocks synchronized.
2. Configure Firebase credentials on every host. If Expo push security is enabled, set `EXPO_ACCESS_TOKEN` on all of them. Set `OPENAI_API_KEY` on each host that should handle location extraction and SPIN matching. Hosts without a key leave new inference for peers.
3. For coverage across regions, set `SPIN_RSS_URL=https://spin3.sos112.si/javno/ODApi/true` on each host and choose its regional live `SPIN_GROUP_ID`. Each receiver keeps its own public catalog. An unmatched call only needs another model check when a receiver has a new or revised report or the pager context changes. A smaller copy of the same catalog does not trigger a repeat. More receivers also mean more Firestore listener reads.

Each receiver can claim jobs from any region. A Firestore transaction reserves a push batch for 30 seconds or a model job for 60 seconds. If a host stops, another eligible host can resume after the reservation expires and any retry delay has passed. An interruption after Expo accepts a push but before the ticket is saved can still cause a repeat delivery. Pager alerts expire after five minutes. A region still needs an online antenna within range to receive new calls.

A private `pagerDays/{date}` document coordinates concurrent Firestore writes for each Ljubljana calendar day. The first upload checks existing history, including deletion markers. Each receiver timestamps its own decode. The first committed body stays canonical; matching calls for the same RIC within 60 seconds add no duplicate row or jobs. If that window crosses midnight, the transaction checks the neighboring date for echoes too. Different RICs still get separate rows, and regular event grouping stays within a calendar day. Changed numbers and substantially different decodes stay separate.

### Receiver monitoring

Set `maintainer: true` on each approved maintainer device's `users/{uid}` document in Firestore. This field is admin-only. Existing `notifyDowntime` settings still apply until you set `maintainer` explicitly. The push worker rechecks approval, role and token before sending. Region, TEST and VAJA preferences apply only to pager calls.

- **No audio:** a running receiver checks its radio once a minute and alerts after two minutes without healthy audio. Quiet pager traffic is normal. This cannot detect a disconnected antenna that still produces audio samples.
- **Offline:** each receiver writes a server timestamp to `receiverHealth/{receiverId}` once a minute. All workers check for timestamps at least five minutes old. The first worker to record the outage queues one alert for all maintainers in the same transaction, even if an audio outage was already reported. Heartbeats continue while the maintainer list reconnects.
- **Recovery:** once the receiver is online with fresh radio audio, it expires unsent outage alerts and queues one recovery notification for maintainers. Startup and short interruptions that never triggered an outage alert stay quiet.

At least one worker must still be online and able to reach Firestore and Expo. With only one receiver, run `bun run start:sync` from `server/` on a separate always-on machine with its own outbox and the same Firebase project and push configuration. It runs the usual background jobs and checks other receivers without registering a radio. No primary server is required. A receiver becomes monitored after its first heartbeat. When retiring or renaming a receiver, stop it and remove its old `receiverHealth` document.

### Message processing

Invalid decoder output and tone-only calls are discarded. Other pages are normalized and stored in a Firestore transaction; echoes are skipped before writes or jobs. Monthly tests use the same daily grouping and test-message visibility and notification preferences as other test messages. Fresh paging sessions queue notifications for approved members with a push token according to those preferences. Empty text pages skip inference. Message writes commit independently of push and OpenAI calls, so model latency does not delay the live feed or notifications.

`pushJobs`, `pushSessions` and `locationJobs` are private Firestore collections. Each push job holds up to 100 recipients with independent tickets, receipt deadlines and retry state. One claim and one result commit process each batch; accepted recipients do not rejoin retries for failed recipients. The process listens for active jobs rather than repeatedly reading them on a timer. Persistent retry times and fenced leases allow unfinished jobs to resume after a restart. Successful push and location jobs are deleted after durable completion; failed jobs remain for diagnosis. Location results are saved before publication, then copied to the canonical message. Expo tokens that are no longer valid are cleared only if the device still has the same token and update time.

The first reception visible to each device in a three-minute paging session sends a normal audible alert. A new RIC in a selected region replaces the visible alert with the filtered title, one unit and reception time per line, plus the original pager body. The receiver keeps the session ID and latest title in `pushSessions` so retries can carry the latest rows. The iOS extension and Android renderer show those rows when expanded; older builds get a standard replacement. On Android builds that advertise native rendering, updates only replace an existing card and do not reopen a dismissed one. Deploy Firestore rules that allow `androidPagerRows` and `iosPagerAlerts` before releasing the app. For real calls, the server sends the iOS interruption level registered by the device (`time-sensitive` or `critical`). TEST, VAJA and receiver status alerts retain the default sound and priority. A new iOS native build also needs a provisioning profile for its notification content extension. Keep the existing app bundle IDs and Expo project.

One shared `users` listener supplies the ingest and push workers. It reads the roster once at startup, then receives changes instead of rereading every device for each page. Push delivery checks the latest cached approval, token, TEST/VAJA switches and region preferences immediately before sending and pauses when the roster listener fails. A recently changed approval can briefly lag in the listener; notifications already submitted to Expo cannot be recalled.

Messages receive a Firestore server `updatedAt` timestamp on creation and on location publication. The app keeps complete history in SQLite and, after one initial full load, downloads only records at or after its saved timestamp. It saves the changes and cursor together and pauses feed listeners while backgrounded. Legacy messages without timestamps are included in the initial load. History grows without increasing each open's steady-state read count. Hard-deleting a message while a phone is offline is not represented in this append-and-update protocol; a fresh cache is needed to reconcile such manual deletions.

Add `OPENAI_API_KEY` to the receiver's ignored `.env` file to enable location extraction. Bun loads `.env` automatically. Optional `EXPO_ACCESS_TOKEN` enables enhanced Expo push security. Keep both values out of Git and restart the receiver after changing them. Missing model credentials do not block reception, message upload or push processing.

From the repository root, run `bun server/scripts/benchmark-location.ts` with a separate `OPENAI_BENCHMARK_API_KEY` set in your environment. It checks exact location and postal address spans on synthetic messages using the receiver's model and validator, and exits nonzero on a mismatch. Pass an older instructions file as the sole argument to benchmark that prompt with the same validator. No Firestore reads or writes are performed.

The app silently creates a Firebase anonymous identity. Approve the device ID shown in its settings:

```sh
bun run member:approve DEVICE_UID "Name"
bun run member:revoke DEVICE_UID
bun run member:list
```

Approval, labels and push tokens are stored together in `users/{uid}` as `approved`, `label` and `expoPushToken`. Reinstalling or clearing app data can create an identity that needs approval again. Revocation stops cloud reads and future notifications. Notifications already submitted to Expo cannot be recalled; an offline phone can keep cached history until it reconnects and receives revocation. Firebase Cloud Messaging remains Expo's Android transport.

### RIC unit mappings

Publish a complete JSON array with `bun run ric:sync FILE`:

```json
[{ "ric": 90473, "unitName": "Unit name", "region": "Ljubljana" }]
```

The command replaces the admin-only `ricUnits` catalog: `ricUnits/{RIC}` contains `{ ric, unitName, region? }` with an unpadded document ID. Omitted mappings are deleted, and an empty array clears the collection. RICs must be unique integers from 0 to 2097151 and names must be nonempty. The receiver copies each unit's name and dispatch region onto its reception. A call can contain units from several regions. Neither the receiving antenna nor the incident address determines the unit's region.

Use the [ReCO name](https://www.gov.si/drzavna-uprava/organi-v-sestavi/uprava-za-zascito-in-resevanje/o-upravi/urad-za-obvescanje-in-alarmiranje/) from [the shared list](../shared/message-filters.ts), or `unknown` to explicitly leave a unit unassigned. For older entries without a region, [the receiver](src/dispatch-region.ts) recognizes known fire association labels using [regional coverage](https://www.gov.si/drzavna-uprava/organi-v-sestavi/uprava-za-zascito-in-resevanje/o-upravi/urad-za-regijsko-delovanje/). Unrecognized or conflicting names stay Unassigned. Add explicit assignments when extending the directory to new areas.

After updating the catalog, `ric:sync` refreshes existing events. It updates the `updatedAt` cursor only for changed events and queues no jobs. Rerun a failed import to finish synchronization, or run `bun run ric:refresh-events` to refresh from Firebase without a mapping file. Run mapping imports and refreshes one at a time.

Update all receivers together, then run `bun run ric:refresh-events` once from `server/` with its existing Admin configuration. Deploy the root Firestore rules allowing `disabledRegions` before enabling the new settings on phones. If migrating from builds that read the RIC catalog directly, update those phones first: the new rules close client catalog access.

### SPIN incident reports

The background worker subscribes to SPIN's public ReCO Ljubljana location hub, group `10015`. Incident notices trigger public detail reads, with repeated notices grouped before matching. The regional [SPIN RSS feed](https://spin3.sos112.si/javno/ODApi/184) is still checked hourly for recovery. Startup and reconnect also refresh retained incidents. Set `SPIN_GROUP_ID=0` for polling only. If changing geography, configure both the public group ID and `SPIN_RSS_URL` to cover the required region; the national RSS URL is `https://spin3.sos112.si/javno/ODApi/true`. An empty `SPIN_RSS_URL` disables the worker. No SPIN account is used.

Only incidents linked to a pager are saved in `spinEvents/{SPIN_ID}`. `messages.spinMatchStatus` records whether the link is `confirmed` by a narrative or `provisional` from early evidence. The app shows municipality, map pin and date for an incident without a narrative; a narrative adds an expandable report. The report and `messages.spinEventId` links are published together in one transaction. Multiple canonical pager messages may link to one incident; archived repeats are excluded from enrichment. Original pager text and extracted locations remain unchanged. Approved phones read only linked reports, cache them in SQLite, and show municipality, event time, narrative and an approximate map action. Responders, actions and outcomes appear only where SPIN includes them in the narrative. SPIN does not provide a reliable resolved status or precise address.

Public candidates from the hub and RSS are kept only on the receiver in `spin-candidates.json` beside the outbox directory, with a three-day retention window. The local cache tracks RSS revisions, detail schedules and when a report was observed. A receiver with older cached details adopts a newer Firestore report from a peer. The cache survives process restarts and records reports that leave RSS before matching. Failed live reads retain numeric incident IDs in `spin-candidates.json.pending`, retry after five minutes following two brief retries, and expire after three days. Successful reads without public details receive only two brief retries and preserve any previous public snapshot. Both files are written atomically and excluded from Git and deployments. Hub-only candidates use the public report creation time until RSS supplies the incident timestamp. Existing linked Firestore reports receive later public updates and match reviews; unmatched candidates never create Firestore incident documents.

Each canonical text pager gets a private `spinJobs/{messageId}` job containing only its retry, lease, expiry and matching state. The job ID identifies the pager; content, unit names, received time and extracted location are read from `messages` when claiming work. On startup, recent unmatched messages from the last three days are seeded once, allowing retained reports to augment recent history. The worker uses the same OpenAI Responses API and `gpt-6-luna` pattern as location extraction, with a strict candidate ID, verified address index and current-link review response. Early entries can match provisionally within 30 minutes from compatible incident type, locality, landmarks, unit context and close registration times, even without an exact pager address. The model selects the best plausible candidate; missing details or another nearby report do not automatically block it. Known contradictions still prevent a match. The existing location extraction call also copies a shorter numbered postal substring into `messages.locationAddress`, preserving the original `location` for display and matching context. Exact address candidates come from the government Geohub locator. When verified addresses are available, partial matches must be within 300 metres of a fitting address. The model uses the full original pager to distinguish towns and broader municipality context. Only successful geocodes are cached, so empty results retry after catalog changes. Logs include address counts and both the proposed and validated decision. Public detail parsing preserves the broad incident type when a detailed category has not yet been assigned. Full narratives can match without a geocoded address. All full reports in the recent three-day archive are candidates; code does not guess matches from words or impose an unvalidated narrow time cutoff. Matching waits for the initial location result, with a timed retry if extraction stalls. Unmatched jobs remember which public report versions have already been checked and expire after three days. Linked report changes queue revalidation. Provisional links retain their review job; a full narrative confirms them, or contradictory evidence removes the link and allows a supported replacement. Rejected incident IDs are saved on the pager so matching does not immediately reattach them. Publishing an extracted location wakes an earlier waiting match. Positive paid results include the selected report snapshot in the ready job, so publication can finish even after that candidate leaves the cache. Paid results are persisted before publishing links and retained in memory if Firestore temporarily rejects the write.

SPIN detail data adds municipality, category and approximate coordinates. Known sparse records are checked hourly for up to 48 hours; full reports are checked again at 24 and 48 hours. The RSS uses stable IDs and incident timestamps for updates, so every recovery poll compares all items. Candidates remain in the local cache after leaving the feed or moving to another region; confirmed reports stay in Firestore for history. SPIN does not document replay or a retention guarantee. An incident created and removed entirely while disconnected can still be missed; hourly recovery and the three-day matching horizon do not guarantee complete capture. Public detail unavailability does not establish deletion or cancellation. No ingestion or matching path sends push notifications.

Benchmark estimates at [Luna Standard prices](https://developers.openai.com/api/docs/models/gpt-6-luna) were $0.10 per 1,000 matching evaluations for the five-item feed and $0.337 for the 23-report historical catalog, without cache savings. At 10 new messages/day and five evaluations/message, this is about $0.15–$0.51/month. With all messages unmatched for three days and eight catalog changes/day, the 23-report case is about $2.42/month in steady state. If every hourly poll changes matching evidence, the same case is about $7.27/month. A larger retained catalog increases these costs. Runtime logs include SPIN request token usage to measure the actual workload. These estimates exclude existing location parsing, Firestore, hosting and taxes.

To correct a link manually, run `bun run spin:unlink MESSAGE_ID` from `server/` with its admin configuration. This removes the canonical pager's link, preserves reports still linked to other canonical pagers, and queues recent messages for rematching. Passing an archived repeat's ID corrects its original pager.

Deploy the root rules and indexes before enabling the worker on the receiver. `spinEvents` permits approved reads only; `spinJobs` remains private. No report ingestion or matching sends notifications. Existing `OPENAI_API_KEY` credentials are used at runtime; benchmark credentials are separate and never saved in the project.

### Activating the optimized protocol

Old per-device push jobs and new batched jobs have different schemas. When upgrading from the old worker, finish its active push jobs before starting the updated receiver. Keep indexes enabled for `receivedAt`, `updatedAt`, `duplicateOf` and active-job queries; the checked-in exemptions remove unused catalog, recipient, text and location indexes. Follow the RIC unit mapping rollout above before deploying the current Firestore rules.

### USB enumeration failures on the box

On 2026-10-10, the H616 box lost its Nooelec receiver after about 12 hours of service uptime. Kernel logs showed repeated USB descriptor/address failures (`-71`, later `-110`) and fallback from EHCI high speed to OHCI at 12 Mbps. User-space `-4` means device unavailable; `-7` means timeout. The receiver was authorised, accessible to the `plugdev` user, active with power management set to `on`, and owned by only one `rtl_fm` process. These failures occurred before pager decoding.

A standalone low-rate `rtl_test` failed too and blocked inside a kernel USB reset until descriptor timeouts completed. A command timeout cannot interrupt that kernel wait immediately. Always stop the receiver before a standalone hardware probe and restore it afterwards. The normal `rtl_fm -s 22050` internally captures about 1.014 million complex samples/second, more than a 12 Mbps USB connection can carry; device detection at that fallback speed does not establish working reception.

Restarting the process, resetting the affected EHCI/OHCI pair, holding its GPIO-backed `usb1-vbus` regulator logically disabled for 10 seconds, and resetting the shared USB PHY/controllers did not recover this failure. No permanent driver, kernel, boot or recovery configuration was changed. The service was restored after each test. A logical regulator state is not a voltage measurement. Do not install an automatic controller-reset loop on the basis of these unsuccessful tests.

The same receiver then failed on two Mac USB ports, with accessory access already allowed. macOS initially detected 480 Mbps but repeatedly logged hardware connection loss and configuration-descriptor transaction errors. A finite `rtl_sdr` capture configured the tuner but timed out after 15 seconds without samples. The receiver later fell back to 12 Mbps on the Mac too. Disconnecting the antenna and leaving the dongle unpowered for five minutes did not recover it. These observations point to an unstable receiver or physical connection; they do not identify the exact hardware defect.

Recovery succeeded on the box by temporarily unbinding only the affected EHCI controller, `5200000.usb`, while retaining its OHCI companion, `5200400.usb`. A standalone Bun FFI probe initialized librtlsdr at 250,000 samples/second, then used a second unclaimed libusb handle to set the volatile EPA maximum packet size to 64 bytes. The vendor transfer wrote `[0x40, 0x00]` to address `0x2158`, index `0x0110`, and verified the bytes with read index `0x0100`. Ten synchronous reads transferred 163,840 I/Q bytes successfully at 12 Mbps. Rebinding EHCI and restoring the service then recovered normal 480 Mbps operation; the original `rtl_fm` logged `Receiver PCM resumed` at 19:13:38 UTC. No custom receiver binary or permanent controller setting was installed. Temporary build dependencies were removed.

This was one successful recovery, not proof of a permanent hardware repair. Stop the service before any probe, bound blocking native reads with an external forced-kill timeout, and restore the controller and service with an exit trap. A process timeout may still wait for a kernel USB reset to finish. Do not substitute the standard 1.014 million-sample capture at 12 Mbps: this diagnostic explicitly reduced both the sample rate and the USB packet size. The initialization warning about an unlocked tuner PLL occurred while sample-rate setup retuned the initial zero frequency, before the explicit pager-frequency tune; it does not establish a failure at 173.250 MHz.

The tested probe and restoration scripts are archived on the Mac in `~/Downloads/subpager-radio-usb-recovery-scripts-2026-10-10/`. The shell script targets the controller used in this incident; verify the receiver's physical controller before reusing it. Normal capture continued for more than five minutes and resumed again after the backend logging deployment. Firestore job listeners now log successful connections and include the SDK error message on disconnect, so an index build failure can be distinguished from a current radio failure.

## Verified reception

On 2026-10-07 this Mac captured three live calls, IDs 1–3, with RICs `0790241`, `0705002` and `0790521`. Each SQLite recording reproduced its exact RIC, function, type and text through native replay. This establishes reception, not coverage or missed-call rate. Reference traffic and live Slovenian diacritics remain unverified. Hardware uses automatic gain, 0 PPM, librtlsdr 2.0.3 and multimon-ng 1.6.1.

A macOS 524288-byte stdout buffer previously delayed PCM by about 12 seconds. The receiver's macOS-only unbuffered environment removed that measured delay. A separate USB transfer error recovered automatically after about 33 seconds; its physical cause is unresolved. The old debug captures were removed; these findings remain here.

## Message fields

The receiver preserves decoded `content`, including rendered markers and raw line breaks. The receiver removes trailing `<EOT>`/`<NUL>` padding and replaces rendered or raw LF/CR line breaks with spaces once, preserving Slovenian characters and other content. Each decoded recording's JSON metadata contains the raw calls; its WAV contains the exact PCM audio supplied to the decoder for replay. New messages and push jobs use Firestore automatic document IDs. Each message ID is generated once before saving the reception to the outbox; retries reuse that ID and read its document directly. The message and its jobs commit in one transaction, with location jobs reusing the message ID. No counters are needed. Existing history retains its original IDs `1–22`. Firebase user UIDs and numeric RIC values retain their original format.

Incoming 22050-Hz PCM passes through a causal fourth-order Butterworth low-pass at 1200 Hz before both recording and decoding. The filter retains its state across native chunks and resets when the receiver relaunches. Node streams preserve backpressure, and byte framing handles split samples. WAV sidecars identify the filter; replay does not filter saved audio again. Receiver gain, frequency and native decoder error correction are unchanged.

On 2026-10-12, offline tests recovered all 26 expected calls from 20 saved valid clips, including cancellations. The three noise-only `SF`, ` #` and address-only events were reproduced exactly from their original captured PCM by prepending noise to establish the decoder's clock phase. Prefix-only controls emitted nothing; output occurred around 7.9 seconds into the original clips, matching their original receipt position. The installed server decoder reproduced all three without the app, Firestore or SPIN. Its synchronization search can mistake noise for valid error-corrected codewords. The filter suppressed these three reproductions and reduced 81 false calls to zero in one constructed 2.99-hour noise stream. In added-noise tests with three seeds per valid clip, the filter recovered 78 of 78 expected calls versus zero of 78 without it at added RMS 2500. These are bounded offline results, not a real-world false-positive rate or a guarantee against missed or false calls. Filtering cannot repair USB disconnects or recover information absent from the RF signal.

`function` is the transmitted two-bit function value, 0–3, often called A–D. Its meaning depends on pager programming; it is not a known incident priority or unit label. All three verified calls used 3. `type` is `alpha` for text, `numeric` for numeric payload, or `tone` for an address-only alert with no content. The configured decoder forces alphanumeric interpretation for local paging, so `type` and function are not interchangeable. See the [pinned decoder implementation](https://github.com/EliasOenal/multimon-ng/blob/1.6.1/pocsag.c).

Numeric RIC remains the transmitted destination address and can filter history. Optional unit names come from the separately maintained Firestore RIC mappings.

## Development checks

```sh
bun run check
bun run lint
bun run format:check
bun test
```

Tests use temporary directories, generated inputs, simulated native processes and mocked SDK operations. They verify atomic outbox recovery, stable retry IDs, upload ordering, replay isolation, recording boundaries and process cleanup. They do not prove RF coverage or real phone delivery and do not install drivers or start host services.
