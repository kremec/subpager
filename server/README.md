# Subpager server

Receives Slovenian POCSAG pages with a Nooelec NESDR SMArt. `rtl_fm` demodulates FM, pinned `multimon-ng 1.6.1` decodes POCSAG, and this Bun/TypeScript process stores pages in Firestore, links SPIN incidents and sends alerts through Expo. There is no local database or HTTP API.

## Physical setup

Connect the antenna cable's SMA connector to the receiver, finger-tight, then plug the receiver into USB. Use the telescopic whip upright near a window, with its entire length above the bottom frame. Put the magnetic base on a metal tray or similar surface and keep it away from computer, power and network cables.

Start with approximately 43 cm of whip above the base. This is a quarter wavelength at 173.250 MHz, a starting point rather than a proven optimum. Use the telescopic antenna rather than the bundled fixed 433 MHz/UHF rods. Automatic gain and 0 PPM are the baseline. Change gain, placement or filtering only using comparable real transmissions.

The [University of Ljubljana receiver study](https://www.lait.fe.uni-lj.si/gradiva/dk/lab/ZARE-rupnik-2020.pdf) documents ZA-RE paging at 173.250 MHz using POCSAG1200. One receiver captures reachable transmitters, not every national call.

## Install and run on Linux

Install [Bun](https://bun.sh/docs/installation) 1.4.3 or newer and the `rtl-sdr` package. On Debian or Ubuntu, build the decoder from `server/`:

```sh
sudo apt-get install rtl-sdr build-essential cmake git
git clone --branch 1.6.1 --depth 1 https://github.com/EliasOenal/multimon-ng.git /tmp/multimon-ng
cmake -S /tmp/multimon-ng -B /tmp/multimon-ng/build -DCMAKE_BUILD_TYPE=Release -DX11_SUPPORT=OFF -DPULSE_AUDIO_SUPPORT=OFF -DSDL3_SCOPE=OFF -DBUILD_GEN_NG=OFF
cmake --build /tmp/multimon-ng/build --target multimon-ng
install -D /tmp/multimon-ng/build/multimon-ng bin/multimon-ng-1.6.1
```

Do not run the server as root. To give its user access to the receiver, add this to `/etc/udev/rules.d/70-subpager-rtlsdr.rules` with that user's group, run `sudo udevadm control --reload-rules`, then unplug and replug the receiver:

```text
SUBSYSTEM=="usb", ATTR{idVendor}=="0bda", ATTR{idProduct}=="2838", GROUP="subpager", MODE="0660"
SUBSYSTEM=="usb", ATTR{idVendor}=="0bda", ATTR{idProduct}=="2832", GROUP="subpager", MODE="0660"
```

If Linux's DVB driver owns the dongle, follow the [Nooelec Ubuntu guide](https://www.nooelec.com/store/downloads/dl/file/id/72/product/0/nesdr_installation_manual_for_ubuntu.pdf). After completing the configuration below, run `bun install` and `bun run start`.

## Configuration

Run from `server/`. Bun loads the private `.env` there and resolves relative paths from that directory. Example for the Postojna receiver with the decoder built above:

```dotenv
RECEIVER_ID=postojna
RTL_FM_PATH=/usr/bin/rtl_fm
MULTIMON_PATH=./bin/multimon-ng-1.6.1
FIREBASE_SERVICE_ACCOUNT_PATH=./receiver-service-account.json
OPENAI_API_KEY=
```

All settings above are required on a radio receiver. Keep `.env` and the Firebase credential file out of Git.

- Use a unique ID of 1–63 lowercase letters, digits, hyphens or underscores, starting with a letter or digit. Set `RTL_FM_PATH` to the tuner or its local wrapper.
- Leave `OPENAI_API_KEY` empty to skip location extraction and matching. Add `EXPO_ACCESS_TOKEN` only if enhanced Expo push security is enabled.
- Admin commands need only `FIREBASE_SERVICE_ACCOUNT_PATH`.

Enable anonymous Firebase Auth and deploy the Firestore rules and indexes from the repository root. Wait for the indexes to finish building. Check settings without starting workers or opening the radio with `bun src/index.ts --check-config`.

## Commands

```sh
bun run member:approve DEVICE_UID "Name"
bun run member:revoke DEVICE_UID
bun run member:list
bun run spin:unlink EVENT_ID          # remove a wrong SPIN link and match again
bun run event:delete EVENT_ID         # remove a page from every phone's history
```

- Device IDs are shown in the app's settings. Reinstalling or clearing app data can create a new ID. An offline phone keeps cached history until it reconnects and receives a revocation.
- Set `maintainer: true` on a device's `users/{uid}` document in Firestore to send it receiver status alerts.
- In Firestore, each `ricUnits/{ric}` mapping needs a nonempty `unitName` and a `region`. Use an exact [ReCO name](../shared/event-filters.ts) such as `Ljubljana`, or `unknown`. Changes apply only to new receptions.
- Never delete `pagerEvents` documents by hand. `event:delete` keeps a marker so that offline phones catch up and echoes stay hidden.

## Replay receiver audio

Each receiver keeps 48 hours of continuous audio in private five-minute files
under `server/data/recordings/` (about 7.62 GB). These are the samples from
`rtl_fm` **before** the pager filter, including periods with no decodes.
Audio stays on the receiver. Files expire on startup and every five minutes
once the entire file is older than 48 hours.

Run from `server/` on the receiver. Use ISO timestamps with a UTC offset or
`Z`. Include a few seconds on either side of the suspected transmission.

```sh
bun run replay 2027-01-02T08:22:30+01:00 2027-01-02T08:23:15+01:00
bun run replay 2027-01-02T07:22:30Z 2027-01-02T07:23:15Z --raw > data/sample.raw
```

Replay joins the requested interval across files and runs the normal filter
and `MULTIMON_PATH` decoder once, printing its JSON without starting the
radio, writing to Firestore or sending alerts. Missing audio fails the
command. `--raw` exports the unfiltered 22,050 Hz mono signed 16-bit
little-endian PCM for testing other filters or decoders. It cannot change
tuner gain or redo FM demodulation. Manually exported files don't expire.

Recording logs and skips audio if storage falls behind or fails, without
blocking live decoding. The receiver checks for at least 1 GiB free before
starting each file and retries storage errors after 30 seconds.

## Deploy to a radio receiver

`server:deploy` requires an OpenRC host with radio settings.

From the repository root, pass the target SSH alias explicitly:

```sh
bun run server:deploy subpager-server
ssh subpager-server
```

Deploy checks the code, uploads the working tree, installs dependencies and validates the staged server against the host's `.env`. If any of those steps fails, the running receiver stays online. Reception pauses while the script replaces the code and restarts the service. The app manifest and patches are only needed in the temporary install directory. The host keeps its `.env`, credentials, native tools and `data/`. Git pushes and app releases do not deploy the server.

The example uses `~/setup/dotfiles/ssh_config`. Press `q` for the shell, then use `logs -f` for live output.

### First upgrade from random event IDs

Keep existing `pagerEvents` and their IDs. New receivers look up pages directly by ID and cannot append to events created by the old version.

1. Before applying the wildcard index exemptions, enable the explicit ascending indexes for `pagerEvents.updatedAt`, `pagerEvents.spinEvent.id` and `spinEvents.eventAt`. Verify they are ready. Keep the old `eventJobs.active` index until the old workers stop. Check that installed clients no longer write `iosPagerAlerts` before updating rules.
2. Switch all receivers together on a fresh Ljubljana day, after 00:01 and before any calls that day. Stop the old receivers and verify no remaining outbox uploads or pending SPIN observations. If a call arrived, drain it with the old version and defer the switch.
3. Check for legacy inactive jobs and archive them outside `eventJobs` before starting the new workers. They watch the whole collection. Apply the remaining index changes and verify the feed and SPIN queries. Deploy to each stopped receiver, then check audio and heartbeats.

The old day indexes, push sessions and SPIN cache files are no longer read. Do not mix versions on rollback either: old workers require the active index and `active: true` on pending jobs.

## Multiple receivers

Every receiver connects directly to the same Firestore project; none is primary. Update all of them together, keep their clocks synchronized, and give each its own `RECEIVER_ID` and data directory. Alerts show that ID verbatim. Run only one process per outbox. Only receivers with an OpenAI key watch processing jobs. If none are online, jobs accumulate until one returns to process them and clear expired matches.

Each receiver polls the [nationwide SPIN feed](https://spin3.sos112.si/javno/ODApi/true) every minute, fetches details for new and changed entries and shares them in `spinEvents`. One receiver claims the hourly refresh of known reports and expiry cleanup via `spinSync/catalog`. This catches corrections that the feed omits, including changes to coordinates. If that receiver goes offline, any receiver can take the next hour. Phones only read the copy on each linked page.

Each receiver writes a heartbeat once a minute. Maintainers get an alert after two minutes without radio audio or five minutes offline, and another on recovery. Quiet pager traffic is normal, and a disconnected antenna that still produces audio samples cannot be detected. At least one other receiver must be online to report an offline receiver.

To rename a receiver, stop it, change `RECEIVER_ID` in its `.env`, then restart it. Verify the new heartbeat and remove the old `receiverHealth/{oldId}` document before it goes stale. When retiring a receiver, stop it and remove its health document.

## Data and recovery

- **Outbox:** each page is written to `data/outbox` before upload, and deleted once Firestore confirms it. Uploads resume after an outage or restart. Files cut short by a crash are kept with a `.rejected` suffix and logged. Copy pending files when moving to another computer.
- **SPIN:** pending requests and unpublished reports stay in memory. After a restart the feed supplies new incidents and the hourly sweep refreshes known ones. Receivers remove reports older than three days from Firestore during hourly refreshes. This leaves phone history intact. An incident missed by all receivers can be lost when it drops out of the feed.
- **Alerts:** there is no push queue. An alert is lost if Expo rejects it or the process crashes after storing the page, but the page stays in the feed. Alerts expire after five minutes.

## How pages are processed

1. **Grouping.** Tone calls are ignored. Receivers derive the same event ID from the Ljubljana calendar day, function and normalized text. Matching ignores case, accents, extra whitespace, commas before whitespace, standalone hyphens and a final period. Everything else must match exactly. The first message keeps its original punctuation. A matching page for the same RIC within 60 seconds is an echo.
2. **Alerts.** Units paged within three minutes of the first share one notification. A later paging alerts again. The event stores the session ID, timing and which receptions to display. A delayed repeat cannot change an already queued revision.
3. **Location.** A model copies the destination from the text. GURS house numbers ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) verify numbered addresses.
4. **SPIN.** Clear first dispatches use public incidents within 30 minutes in either direction, nationwide. Location extraction also flags possible follow-ups and uncertain cases for comparison with earlier written reports. An existing link is always considered for review. With a verified address, the incident must be within 300 metres, or 2 km once it has a written report. Links without a written report are reviewed again when SPIN changes, for up to three days. Rejected links are never reused.

`function` is the transmitted two-bit value, 0–3. It is not a known priority or unit label.

## Development checks

```sh
bun run check
bun run lint
bun run format:check
```
