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
SPIN_GROUP_IDS=10015,10020,10013,10014,10018
SPIN_RSS_URL=https://spin3.sos112.si/javno/ODApi/true
OPENAI_API_KEY=
EXPO_ACCESS_TOKEN=
```

All eight settings are required on a radio receiver. Keep `.env` and the Firebase credential file out of Git.

- Use a unique ID of 1–63 lowercase letters, digits, hyphens or underscores, starting with a letter or digit. Set `RTL_FM_PATH` to the tuner or its local wrapper.
- The nationwide RSS feed covers all regions hourly. The live groups above are Ljubljana, Postojna, Kranj, Brežice and Nova Gorica. To add another live region, append its [SPIN area ID](https://spin3.sos112.si/api/javno/odObmocje) to the comma-separated list. Use `0` alone to poll without live updates, or `0` and an empty URL to disable SPIN.
- With the old `SPIN_GROUP_ID`, the Ljubljana (10015, feed 184) and Postojna (10020, feed 150) configurations automatically use the nationwide settings above. Other legacy settings keep their feed and group. When switching to `SPIN_GROUP_IDS`, set the nationwide URL too: the explicit list uses the configured URL as written.
- Leave `OPENAI_API_KEY` empty to skip location extraction and matching. Leave `EXPO_ACCESS_TOKEN` empty unless enhanced Expo push security is enabled.
- Admin commands need only `FIREBASE_SERVICE_ACCOUNT_PATH`.

Enable anonymous Firebase Auth and deploy the Firestore rules and indexes from the repository root. Wait for the `receiverHealth` index to finish building. Check settings without starting workers or opening the radio with `bun src/index.ts --check-config`.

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

## Moving from config.json

Complete the host's `.env` above, preserving its keys and executable paths. Keep the old ID (`main` if omitted) unless intentionally renaming the receiver. If a local tuner wrapper needs its own environment variables, keep them. The radio uses device 0, 173.250 MHz, automatic gain and 0 PPM.

If the outbox was elsewhere, drain it before switching to `data/outbox`. With the service stopped, move any adjacent `spin-candidates.json` into `data/` if its directory changed.

For OpenRC, replace `$directory/config.json` in `required_files` with `$directory/.env` if not already listed. Keep the old file for rollback until the new service is healthy. The server no longer reads `config.json` or `SUBPAGER_CONFIG`.

## Deploy to a radio receiver

`server:deploy` requires an OpenRC host with radio settings.

Before upgrading to the shared catalog, deploy the [Firestore indexes](../firestore.indexes.json) and wait for the `receiverHealth` index to be ready. Stop all older receivers before starting the new version: older versions delete incidents when their last page is unlinked.

From the repository root, pass the target SSH alias explicitly:

```sh
bun run server:deploy subpager-server
ssh subpager-server
```

Deploy checks the code, uploads the working tree, installs dependencies and validates the staged server against the host's `.env`. If any of those steps fails, the running receiver stays online. Reception pauses while the script replaces the code and restarts the service. The host keeps its `.env`, credentials, native tools and `data/`. Git pushes and app releases do not deploy the server.

The example uses `~/setup/dotfiles/ssh_config`. Press `q` for the shell, then use `logs -f` for live output.

## Multiple receivers

Every receiver connects directly to the same Firestore project; none is primary. Update all of them together, keep their clocks synchronized, and give each its own `RECEIVER_ID` and data directory. Alerts show that ID verbatim. Run only one process per outbox. Receivers with an empty `OPENAI_API_KEY` leave matching to the others.

SPIN-enabled receivers independently discover incidents through RSS and live updates and share them in `spinEvents`. One receiver claims the hourly refresh of known reports and expiry cleanup via `spinSync/catalog`. If it goes offline, any receiver can take the next hour. Phones only read the copy on each linked page.

Each receiver writes a heartbeat once a minute. Maintainers get an alert after two minutes without radio audio or five minutes offline, and another on recovery. Quiet pager traffic is normal, and a disconnected antenna that still produces audio samples cannot be detected. At least one other receiver must be online to report an offline receiver.

To rename a receiver, stop it, change `RECEIVER_ID` in its `.env`, then restart it. Verify the new heartbeat and remove the old `receiverHealth/{oldId}` document before it goes stale. When retiring a receiver, stop it and remove its health document.

## Data and recovery

- **Outbox:** each page is written to `data/outbox` before upload, and deleted once Firestore confirms it. Uploads resume after an outage or restart. Files cut short by a crash are kept with a `.rejected` suffix and logged. Copy pending files when moving to another computer.
- **SPIN:** `data/spin-candidates.json` keeps unread IDs and reports awaiting upload. Receivers remove reports older than three days from Firestore during hourly refreshes. This leaves phone history intact. An incident missed by all receivers can be lost when it drops out of the feed.
- **Alerts:** there is no push queue. An alert is lost if Expo rejects it or the process crashes after storing the page, but the page stays in the feed. Alerts expire after five minutes.

## How pages are processed

1. **Grouping.** Matching pages share one event per Ljubljana calendar day. Long texts tolerate a few decoding errors, but numbers must match. The same RIC within 60 seconds is an echo.
2. **Alerts.** Units paged within three minutes of the first share one notification. A later paging alerts again.
3. **Location.** A model copies the destination from the text. GURS house numbers ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) verify numbered addresses.
4. **SPIN.** Clear first dispatches use public incidents within 30 minutes in either direction, nationwide. Location extraction also flags possible follow-ups and uncertain cases for comparison with earlier written reports. An existing link is always considered for review. With a verified address, the incident must be within 300 metres, or 2 km once it has a written report. Links without a written report are reviewed again when SPIN changes, for up to three days. Rejected links are never reused.

`function` is the transmitted two-bit value, 0–3. It is not a known priority or unit label.

## Development checks

```sh
bun run check
bun run lint
bun run format:check
```
