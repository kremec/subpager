# Subpager server

Receive Slovenian POCSAG pages with a Nooelec NESDR SMArt. This Bun/TypeScript process decodes radio pages, keeps unsent pages in a small filesystem outbox and commits them to Firestore. Firebase Auth provides anonymous identities. Firestore owns event history, device approval and durable push and event jobs; this process uploads events and handles those jobs independently. There is no receiver database or HTTP API. `rtl_fm` demodulates FM and pinned `multimon-ng 1.6.1` decodes POCSAG. Runtime dependencies are the Firebase Admin SDK and `fast-xml-parser` for validated RSS parsing.

## Branches

Use `develop` for active changes and `main` for reviewed releases. The previous SQLite/Firebase receiver is preserved at commit `39829c3`; the temporary migration archives were deleted after verifying Firestore.

## Physical setup

Connect the antenna cable's SMA connector to the receiver, finger-tight, then plug the receiver into USB. Use the telescopic whip upright near a window, with its entire length above the bottom frame. Put the magnetic base on a metal tray or similar surface and keep it away from computer, power and network cables.

Start with approximately 43 cm of whip above the base. This is a quarter wavelength at 173.250 MHz, a starting point rather than a proven optimum. Use the telescopic antenna rather than the bundled fixed 433 MHz/UHF rods. Automatic gain and 0 PPM are the baseline. Change gain, placement or filtering only using comparable real transmissions.

The [University of Ljubljana receiver study](https://www.lait.fe.uni-lj.si/gradiva/dk/lab/ZARE-rupnik-2020.pdf) documents ZA-RE paging at 173.250 MHz using POCSAG1200. One receiver captures reachable transmitters, not every national call.

## Install and run on Linux

On Debian or Ubuntu, install [Bun](https://bun.sh/docs/installation), then run from the repository root:

```sh
bun install
cd server
bun run setup
# Configure Firebase in config.json before starting.
bun run start
```

Setup uses apt to install the receiver and build tools, builds `bin/multimon-ng-1.6.1`, and creates `config.json` only if missing. On other Linux distributions, install `rtl-sdr` and `multimon-ng 1.6.1` manually, run `bun run init` from `server/`, and set `radio.multimonPath` to the installed decoder.

For non-root USB permissions on Debian or Ubuntu, run `bun run setup --configure-usb`, then unplug/replug the receiver. If Linux's DVB driver owns the dongle, follow the [Nooelec Ubuntu guide](https://www.nooelec.com/store/downloads/dl/file/id/72/product/0/nesdr_installation_manual_for_ubuntu.pdf). Do not run the server as root.

## Deploy to the TV box

From the repository root on your development machine:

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
SUBPAGER_CONFIG=/path/config.json bun run start
bun run start:sync                             # sync and monitor other receivers without a radio
bun run member:approve DEVICE_UID "Name"
bun run member:revoke DEVICE_UID
bun run member:list
bun run ric:sync /path/ric-units.json            # replace cloud RIC mappings and refresh event names and regions
bun run ric:sync --refresh                      # refresh event names and regions from the existing Firebase catalog
bun run event:delete EVENT_ID                  # remove a pager event from synced history
```

Use `event:delete` instead of hard-deleting a pager event. It retains the event body, type, function and reception RICs and times for echo detection, sets `deleted: true` with a fresh `updatedAt`, and removes the event's location, SPIN link, push session and active jobs. Keep deletion markers so offline phones can catch up. Already sent notifications cannot be recalled.

Startup logs `Subpager Firestore`, then `Receiver PCM resumed` when audio samples arrive. Restart the receiver after changing configuration.

The receiver watchdog restarts its native processes after 30 seconds without PCM while the server is running. Quiet traffic alone is not a failure: audio samples continue on an idle channel. Missed transmissions while stopped, asleep or disconnected cannot be recovered.

## Outbox and recordings

Each reception gets a locally generated Firestore automatic document ID before it is written to `outbox`, default `./data/outbox`. The receiver writes one private JSON file per unsent page, syncs its contents, renames it atomically and syncs the directory. Complete temporary files left before a rename are recovered at startup. Incomplete temporary files are renamed with an `.incomplete` suffix and their paths are logged. Their bytes are retained without blocking reception or valid queued uploads. A storage failure stops reception with an error.

The receiver drains the outbox on startup, after a new reception and when a retry is due. Uploads use batches of at most 100 pages, ordered by reception time with document ID ties. One upload runs at a time. Each file is deleted as soon as Firestore acknowledges its page, so an interrupted batch resumes at the first unacknowledged page. A connection failure, lost acknowledgement or restart retains the same document ID, so Firestore transactions can recognize retries without creating duplicate events or notification jobs. Malformed files and conflicting source IDs are renamed with a `.rejected` suffix for inspection; later pages continue uploading. Upload failures back off from 15 seconds to five minutes. Shutdown waits for an upload already in flight. Run only one receiver process against an outbox. When moving computers, copy pending outbox files before starting reception on the new computer.

Matching calls share one Firestore event per Europe/Ljubljana calendar day with `receptions: [{ric, time}]`, ordered from oldest to newest. Matching compares against the canonical body rather than a chain of similar receptions. Long alpha pages tolerate a few decoding errors, while changed numbers and short differing instructions stay separate. A repeat for the same RIC within 60 seconds of a retained reception is treated as an echo and adds no receipt or jobs. Different RICs and later pagings remain in that day's event. The event stores no separate `ric`, `rics`, `receivedAt` or `sourceIds` fields. Outbox IDs identify new event documents; reception matching makes merged retries safe. Deleted events retain their reception history to prevent retry resurrection. Delete and unlink commands use event document IDs.

Paging sessions still produce alerts: receptions within three minutes of the session's first paging share one notification batch, while a later session can alert again. Location extraction runs once for the fixed canonical body. Later sessions refresh SPIN matching using the latest reception time and all mapped units, without restarting an in-flight location lookup. The app displays the stored receptions above one event body and orders feed events by their latest visible reception.

Existing history was migrated on 2026-10-12 with the receiver stopped and a private backup saved. Original archives and receiver logs supplied all 69 RIC/time pairs. The migration merged compatible events, removed merged jobs, retained deletion markers for offline phone caches and refreshed existing SPIN jobs using the latest paging time. The one-time migration and backups are kept privately outside Git. Installed apps must update to version 0.0.7 for the reception-array schema.

Decoded-page audio recording is enabled by default. Recordings stay on the server computer in `clips.directory`, default `./data/clips`, as WAV files with adjacent JSON metadata. Each clip includes eight seconds before decoding and four seconds after; nearby calls can share a clip. Recordings have no count or storage limit and are never deleted automatically. Continuous recording is not supported. Set `clips.enabled` to `false` to disable decoded-page recording. Audio is not uploaded to Firestore. The filesystem outbox remains separate from recordings.

Server output uses UTC timestamps and severity. Received-call logs include source ID, reception time, RIC, function, type and raw content. OpenAI usage logs include the operation and model. SPIN logs include both proposed and validated matches. Known tuner startup diagnostics are suppressed. Repeated errors print at most once every five minutes; changed failures and recovery print immediately. Control characters are escaped and log lines are bounded.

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

A private `pagerDays/{date}` document coordinates concurrent Firestore writes for each Ljubljana calendar day. It lists event IDs, including deletion markers, so concurrent receivers agree on which events to check without scanning history. Each receiver timestamps its own decode. The first committed body stays canonical; matching calls for the same RIC within 60 seconds add no duplicate row or jobs. If that window crosses midnight, the transaction checks the neighboring date for echoes too. Different RICs still get separate rows, and regular event grouping stays within a calendar day. Changed numbers and substantially different decodes stay separate.

### Receiver monitoring

Set `maintainer: true` on each approved maintainer device's `users/{uid}` document in Firestore. This field is admin-only. The push worker rechecks approval, role and token before sending. Region, TEST and VAJA preferences apply only to pager calls.

- **No audio:** a running receiver checks its radio once a minute and alerts after two minutes without healthy audio. Quiet pager traffic is normal. This cannot detect a disconnected antenna that still produces audio samples.
- **Offline:** each receiver writes a server timestamp to `receiverHealth/{receiverId}` once a minute. All workers check for timestamps at least five minutes old. The first worker to record the outage queues one alert for all maintainers in the same transaction, even if an audio outage was already reported. Heartbeats continue while the maintainer list reconnects.
- **Recovery:** once the receiver is online with fresh radio audio, it expires unsent outage alerts and queues one recovery notification for maintainers. Startup and short interruptions that never triggered an outage alert stay quiet.

At least one worker must still be online and able to reach Firestore and Expo. With only one receiver, run `bun run start:sync` from `server/` on a separate always-on machine with its own outbox and the same Firebase project and push configuration. It runs the usual background jobs and checks other receivers without registering a radio. No primary server is required. A receiver becomes monitored after its first heartbeat. When retiring or renaming a receiver, stop it and remove its old `receiverHealth` document.

### Event processing

Invalid decoder output and tone-only calls are discarded. Other pages are normalized and stored in a Firestore transaction; echoes are skipped before writes or jobs. Monthly tests use the same daily grouping and test event visibility and notification preferences as other test events. Fresh paging sessions queue notifications for approved members with a push token according to those preferences. Empty text pages skip inference. Event writes commit independently of push and OpenAI calls, so model latency does not delay the live feed or notifications.

`pushJobs`, `pushSessions` and `eventJobs` are private Firestore collections. Each push job holds up to 100 recipients with independent tickets, receipt deadlines and retry state. One claim and one result commit process each batch; accepted recipients do not rejoin retries for failed recipients. The process listens for active jobs rather than repeatedly reading them on a timer. Persistent retry times and fenced leases allow unfinished jobs to resume after a restart. Successful push jobs are deleted after receipt confirmation. Failed batches remain for diagnosis. Expo tokens that are no longer valid are cleared only if the device still has the same token and update time.

The first reception visible to each device in a three-minute paging session sends a normal audible alert. A new RIC in a selected region replaces the visible alert with the filtered title, one unit and reception time per line, plus the original pager body. The receiver keeps the session ID and latest title in `pushSessions` so retries can carry the latest rows. The iOS extension and Android renderer show those rows when expanded; older builds get a standard replacement. On Android builds that advertise native rendering, updates only replace an existing card and do not reopen a dismissed one. Deploy Firestore rules that allow `androidPagerRows` and `iosPagerAlerts` before releasing the app. For real calls, the server sends the iOS interruption level registered by the device (`time-sensitive` or `critical`). TEST, VAJA and receiver status alerts retain the default sound and priority. A new iOS native build also needs a provisioning profile for its notification content extension. Keep the existing app bundle IDs and Expo project.

One shared `users` listener supplies the ingest and push workers. It reads the roster once at startup, then receives changes instead of rereading every device for each page. Push delivery checks the latest cached approval, token, TEST/VAJA switches and region preferences immediately before sending and pauses when the roster listener fails. A recently changed approval can briefly lag in the listener; notifications already submitted to Expo cannot be recalled.

The server updates `pagerEvents.updatedAt` whenever an event changes, including location and SPIN corrections. After the first full sync, the app requests only events at or after its saved timestamp. SQLite commits the events and timestamp together.

Add `OPENAI_API_KEY` to the receiver's ignored `.env` file to enable location extraction. Bun loads `.env` automatically. Optional `EXPO_ACCESS_TOKEN` enables enhanced Expo push security. Keep both values out of Git and restart the receiver after changing them. Missing model credentials do not block reception, event upload or push processing.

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

Use the [ReCO name](https://www.gov.si/drzavna-uprava/organi-v-sestavi/uprava-za-zascito-in-resevanje/o-upravi/urad-za-obvescanje-in-alarmiranje/) from [the shared list](../shared/event-filters.ts), or `unknown` to explicitly leave a unit unassigned. For older entries without a region, [the receiver](src/dispatch-region.ts) recognizes known fire association labels using [regional coverage](https://www.gov.si/drzavna-uprava/organi-v-sestavi/uprava-za-zascito-in-resevanje/o-upravi/urad-za-regijsko-delovanje/). Unrecognized or conflicting names stay Unassigned. Add explicit assignments when extending the directory to new areas.

After updating the catalog, `ric:sync` refreshes existing events. It updates the `updatedAt` cursor only for changed events and queues no jobs. Rerun a failed import to finish synchronization, or run `bun run ric:sync --refresh` to refresh from Firebase without a mapping file. Run mapping imports and refreshes one at a time.

### SPIN incident reports

The background worker subscribes to SPIN's public ReCO Ljubljana location hub, group `10015`. Incident notices trigger public detail reads, with repeated notices grouped before matching. The regional [SPIN RSS feed](https://spin3.sos112.si/javno/ODApi/184) is still checked hourly for recovery. Startup and reconnect also refresh retained incidents. Set `SPIN_GROUP_ID=0` for polling only. If changing geography, configure both the public group ID and `SPIN_RSS_URL` to cover the required region; the national RSS URL is `https://spin3.sos112.si/javno/ODApi/true`. An empty `SPIN_RSS_URL` disables the worker. No SPIN account is used.

The server stores linked incidents in `spinEvents/{id}` and copies the public report into each linked `pagerEvents` document as `spinEvent`. Corrections find all links by `spinEvent.id` and update their copies and timestamps in the same transaction. Removing the last link deletes the canonical report. Phones only read the feed.

Public candidates from the hub and RSS are kept only on the receiver in `spin-candidates.json` beside the outbox directory, with a three-day retention window. The local cache tracks RSS revisions, detail schedules and when a report was observed. A receiver with older cached details adopts a newer Firestore report from a peer. The cache survives process restarts and records reports that leave RSS before matching. Failed live reads retain numeric incident IDs in `spin-candidates.json.pending`, retry after five minutes following two brief retries, and expire after three days. Successful reads without public details receive only two brief retries and preserve any previous public snapshot. Both files are written atomically and excluded from Git and deployments. Hub-only candidates use the public report creation time until RSS supplies the incident timestamp. Existing linked Firestore reports receive later public updates and match reviews; unmatched candidates never create Firestore incident documents.

Each new text event gets one private `eventJobs/{eventId}` document. The receiver claims one step at a time. A unique claim ID prevents a late response from overwriting a replacement or deleted job. Each step commits its result and the next job state together. If the commit fails, that receiver retries its in-memory result before calling the model again. A crash before commit can still repeat a model call.

1. **Location.** Extract the full destination once as an exact substring of the pager text. Keep the whole phrase (for example “PRI MOSTU PRED NASLOVOM JELŠE 14”) in `location` for the map link and SPIN matching. After extraction retries run out, matching can still use the original text. Location extraction works even with SPIN disabled.
2. **Matching.** Compare against the last three days of public incidents using the original text, units, timing and location. Both steps use the OpenAI Responses API with `gpt-6-luna`. Before either lookup, discard unlinked incidents without a narrative more than 30 minutes from dispatch. If no candidates remain, wait for new reports without calling GURS or the model. Keep existing links for review. A provisional match must be within 30 minutes and, when GURS verifies a numbered address, within 300 metres of a fitting address. Full narratives can match without a geocoded address.
3. **Review.** Provisional links and unmatched events wait for new or revised evidence. Checked report versions are shared across receivers. Contradictory evidence can replace or remove a link; rejected IDs stay on the pager. Confirmed matches and expired jobs leave the queue. New map requests take priority over background reviews.

For numbered locations, the receiver queries the public [GURS house numbers service](https://ipi.eprostor.gov.si/wfs-si-gurs-kn/wfs?service=WFS&version=2.0.0&request=GetCapabilities) (`SI.GURS.KN:NASLOVI_HS`, Geodetska uprava Republike Slovenije, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). It checks street or settlement, house number and suffix against the original phrase. If extra words do not match the returned town, the receiver checks the [GURS register of places and streets](https://ipi.eprostor.gov.si/wfs-si-gurs-rpe/wfs?service=WFS&version=2.0.0&request=GetCapabilities) to distinguish a conflicting locality or longer street name from a venue. Both lookups share a ten-second deadline. A lookup failure leaves full reports eligible but defers provisional matching until the next report change.

SPIN detail data adds municipality, category and approximate coordinates. Known sparse records are checked hourly for up to 48 hours; full reports are checked again at 24 and 48 hours. The RSS uses stable IDs and incident timestamps for updates, so every recovery poll compares all items. Candidates remain in the local cache after leaving the feed or moving to another region; confirmed reports stay in Firestore for history. SPIN does not document replay or a retention guarantee. An incident created and removed entirely while disconnected can still be missed; hourly recovery and the three-day matching horizon do not guarantee complete capture. Public detail unavailability does not establish deletion or cancellation. No ingestion or matching path sends push notifications.

Benchmark estimates at [Luna Standard prices](https://developers.openai.com/api/docs/models/gpt-6-luna) were $0.10 per 1,000 matching evaluations for the five-item feed and $0.337 for the 23-report historical catalog, without cache savings. At 10 new events/day and five evaluations/event, this is about $0.15–$0.51/month. With all events unmatched for three days and eight catalog changes/day, the 23-report case is about $2.42/month in steady state. If every hourly poll changes matching evidence, the same case is about $7.27/month. A larger retained catalog increases these costs. Runtime logs include SPIN request token usage to measure the actual workload. These estimates exclude existing location parsing, Firestore, hosting and taxes.

To correct a link manually, run `bun run spin:unlink EVENT_ID` from `server/` with its admin configuration. This removes the canonical pager's link, preserves reports still linked to other canonical pagers, and queues recent events for rematching.

Only approved phones can read `pagerEvents`. The server owns `spinEvents`, `ricUnits`, `pagerDays`, `receiverHealth`, `pushSessions`, `pushJobs` and `eventJobs`. Only the Admin SDK can access them. SPIN matching and corrections never send notifications.

### Pager event migration

For an existing installation using `messages`, switch all receivers and phones together. Use the new code and the existing Admin configuration from `server/`.

1. Run `bun scripts/migrate-pager-events.ts` for a read-only check. Resolve missing reports or conflicting documents before proceeding.
2. Finish pending pushes, location extractions and ready SPIN results. Stop all old receivers and sync workers, then back up Firestore. The migration refuses unfinished locations and unpublished ready matches.
3. Run `bun scripts/migrate-pager-events.ts --apply`. It copies events with their original IDs and timestamps, builds `pagerDays.eventIds`, and renames the TEST/VAJA preferences to `showTestEvents` and `showVajaEvents`. It copies active SPIN matches to `eventJobs`, drops the old lookup addresses, converts `notifyDowntime` to `maintainer` without overriding explicit roles, and renames the active push jobs’ event key to `eventId`. The source collections stay intact. Repeat the dry run and confirm zero pending writes before restarting anything.
4. Run `bun run ric:sync --refresh` to populate historical regions. Deploy the root Firestore indexes and rules, then start the updated receivers and install the matching app. The new rules disable the previous feed.
5. After verifying the cutover, retire the old `messages`, `spinJobs` and `locationJobs` collections. Do not rerun the migration against a live feed.

### USB enumeration failures on the box

On 2026-10-10, the H616 box lost its Nooelec receiver after about 12 hours of service uptime. Kernel logs showed repeated USB descriptor/address failures (`-71`, later `-110`) and fallback from EHCI high speed to OHCI at 12 Mbps. User-space `-4` means device unavailable; `-7` means timeout. The receiver was authorised, accessible to the `plugdev` user, active with power management set to `on`, and owned by only one `rtl_fm` process. These failures occurred before pager decoding.

A standalone low-rate `rtl_test` failed too and blocked inside a kernel USB reset until descriptor timeouts completed. A command timeout cannot interrupt that kernel wait immediately. Always stop the receiver before a standalone hardware probe and restore it afterwards. The normal `rtl_fm -s 22050` internally captures about 1.014 million complex samples/second, more than a 12 Mbps USB connection can carry; device detection at that fallback speed does not establish working reception.

Restarting the process, resetting the affected EHCI/OHCI pair, holding its GPIO-backed `usb1-vbus` regulator logically disabled for 10 seconds, and resetting the shared USB PHY/controllers did not recover this failure. No permanent driver, kernel, boot or recovery configuration was changed. The service was restored after each test. A logical regulator state is not a voltage measurement. Do not install an automatic controller-reset loop on the basis of these unsuccessful tests.

Recovery succeeded on the box by temporarily unbinding only the affected EHCI controller, `5200000.usb`, while retaining its OHCI companion, `5200400.usb`. A standalone Bun FFI probe initialized librtlsdr at 250,000 samples/second, then used a second unclaimed libusb handle to set the volatile EPA maximum packet size to 64 bytes. The vendor transfer wrote `[0x40, 0x00]` to address `0x2158`, index `0x0110`, and verified the bytes with read index `0x0100`. Ten synchronous reads transferred 163,840 I/Q bytes successfully at 12 Mbps. Rebinding EHCI and restoring the service then recovered normal 480 Mbps operation; the original `rtl_fm` logged `Receiver PCM resumed` at 19:13:38 UTC. No custom receiver binary or permanent controller setting was installed. Temporary build dependencies were removed.

This was one successful recovery, not proof of a permanent hardware repair. Stop the service before any probe, bound blocking native reads with an external forced-kill timeout, and restore the controller and service with an exit trap. A process timeout may still wait for a kernel USB reset to finish. Do not substitute the standard 1.014 million-sample capture at 12 Mbps: this diagnostic explicitly reduced both the sample rate and the USB packet size. The initialization warning about an unlocked tuner PLL occurred while sample-rate setup retuned the initial zero frequency, before the explicit pager-frequency tune; it does not establish a failure at 173.250 MHz.

The tested probe and restoration scripts are archived on the development machine in `~/Downloads/subpager-radio-usb-recovery-scripts-2026-10-10/`. The shell script targets the controller used in this incident; verify the receiver's physical controller before reusing it. Normal capture continued for more than five minutes and resumed again after the backend logging deployment. Firestore job listeners now log successful connections and include the SDK error message on disconnect, so an index build failure can be distinguished from a current radio failure.

## Event fields

The receiver stores decoded text with real line breaks. It converts rendered `<CR>`/`<LF>` markers and raw line endings to LF and trims surrounding whitespace and trailing `<EOT>`/`<NUL>` padding. Grouping treats line breaks and spaces alike. Each decoded recording's JSON metadata contains the raw calls; its WAV contains the exact PCM audio supplied to the decoder on that receiver. New events and push jobs use Firestore automatic document IDs. Each source ID is generated once before saving the reception to the outbox; retries reuse that ID and read its document directly. The event and its jobs commit in one transaction, with event jobs reusing the event ID. No counters are needed. Existing history retains its original IDs `1–22`. Firebase user UIDs and numeric RIC values retain their original format.

Incoming 22050-Hz PCM passes through a causal fourth-order Butterworth low-pass at 1200 Hz before both recording and decoding. The filter retains its state across native chunks and resets when the receiver relaunches. Node streams preserve backpressure, and byte framing handles split samples. WAV sidecars identify the filter. Receiver gain, frequency and native decoder error correction are unchanged.

On 2026-10-12, offline tests recovered all 26 expected calls from 20 saved valid clips, including cancellations. The three noise-only `SF`, ` #` and address-only events were reproduced exactly from their original captured PCM by prepending noise to establish the decoder's clock phase. Prefix-only controls emitted nothing; output occurred around 7.9 seconds into the original clips, matching their original receipt position. The installed server decoder reproduced all three without the app, Firestore or SPIN. Its synchronization search can mistake noise for valid error-corrected codewords. The filter suppressed these three reproductions and reduced 81 false calls to zero in one constructed 2.99-hour noise stream. In added-noise tests with three seeds per valid clip, the filter recovered 78 of 78 expected calls versus zero of 78 without it at added RMS 2500. These are bounded offline results, not a real-world false-positive rate or a guarantee against missed or false calls. Filtering cannot repair USB disconnects or recover information absent from the RF signal.

`function` is the transmitted two-bit function value, 0–3, often called A–D. Its meaning depends on pager programming; it is not a known incident priority or unit label. `type` is `alpha` for text, `numeric` for numeric payload, or `tone` for an address-only alert with no content. The configured decoder forces alphanumeric interpretation for local paging, so `type` and function are not interchangeable. See the [pinned decoder implementation](https://github.com/EliasOenal/multimon-ng/blob/1.6.1/pocsag.c).

Numeric RIC remains the transmitted destination address and can filter history. Optional unit names come from the separately maintained Firestore RIC mappings.

## Development checks

```sh
bun run check
bun run lint
bun run format:check
```
