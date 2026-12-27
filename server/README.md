# Subpager server

Receives Slovenian POCSAG pages with a Nooelec NESDR SMArt. `rtl_fm` demodulates FM, pinned `multimon-ng 1.6.1` decodes POCSAG, and this Bun/TypeScript process stores pages in Firestore, links SPIN incidents and sends alerts through Expo. There is no local database or HTTP API.

## Physical setup

Connect the antenna cable's SMA connector to the receiver, finger-tight, then plug the receiver into USB. Use the telescopic whip upright near a window, with its entire length above the bottom frame. Put the magnetic base on a metal tray or similar surface and keep it away from computer, power and network cables.

Start with approximately 43 cm of whip above the base. This is a quarter wavelength at 173.250 MHz, a starting point rather than a proven optimum. Use the telescopic antenna rather than the bundled fixed 433 MHz/UHF rods. Automatic gain and 0 PPM are the baseline. Change gain, placement or filtering only using comparable real transmissions.

The [University of Ljubljana receiver study](https://www.lait.fe.uni-lj.si/gradiva/dk/lab/ZARE-rupnik-2020.pdf) documents ZA-RE paging at 173.250 MHz using POCSAG1200. One receiver captures reachable transmitters, not every national call.

## Install and run on Linux

On Debian or Ubuntu, install [Bun](https://bun.sh/docs/installation) 1.4 or newer, then run from the repository root:

```sh
bun install
cd server
bun run setup
# Configure Firebase in config.json before starting.
bun run start
```

Setup uses apt to install the receiver and build tools, builds `bin/multimon-ng-1.6.1`, and creates `config.json` only if missing. On other Linux distributions, install `rtl-sdr` and `multimon-ng 1.6.1` manually, run `bun run init`, and set `radio.multimonPath` to the installed decoder.

For non-root USB permissions on Debian or Ubuntu, run `bun run setup --configure-usb`, then unplug/replug the receiver. If Linux's DVB driver owns the dongle, follow the [Nooelec Ubuntu guide](https://www.nooelec.com/store/downloads/dl/file/id/72/product/0/nesdr_installation_manual_for_ubuntu.pdf). Do not run the server as root.

## Configuration

Set `SUBPAGER_CONFIG` to select a config file; it defaults to `./config.json`. Paths are relative to that file, and executable names without a slash use PATH. Restart the server after any change.

1. Download a service account JSON from Firebase project settings and store it outside Git with private file permissions. Set `firebase.serviceAccountPath` and the matching `firebase.projectId`.
2. Enable anonymous Firebase Auth and deploy the Firestore rules from the repository root.
3. Put `OPENAI_API_KEY` in the ignored `.env` file to extract locations and match SPIN incidents. Reception and alerts work without it.
4. If enhanced Expo push security is enabled, also set `EXPO_ACCESS_TOKEN`.

SPIN defaults to the Ljubljana region. For another region, set both the live hub's `SPIN_GROUP_ID` and `SPIN_RSS_URL`; the national feed is `https://spin3.sos112.si/javno/ODApi/true`. `SPIN_GROUP_ID=0` polls hourly without live updates, and an empty `SPIN_RSS_URL` disables SPIN.

## Commands

```sh
bun run start:sync                    # run without a radio and monitor other receivers
bun run member:approve DEVICE_UID "Name"
bun run member:revoke DEVICE_UID
bun run member:list
bun run ric:sync FILE                 # replace all RIC mappings and refresh stored events
bun run ric:sync --refresh            # refresh stored events from the current mappings
bun run spin:unlink EVENT_ID          # remove a wrong SPIN link and match again
bun run event:delete EVENT_ID         # remove a page from every phone's history
```

- Device IDs are shown in the app's settings. Reinstalling or clearing app data can create a new ID. An offline phone keeps cached history until it reconnects and receives a revocation.
- Set `maintainer: true` on a device's `users/{uid}` document in Firestore to send it receiver status alerts.
- Never delete `pagerEvents` documents by hand. `event:delete` keeps a marker so that offline phones catch up and echoes stay hidden.
- RIC mappings are a complete JSON array: `[{ "ric": 90473, "unitName": "Unit name", "region": "Ljubljana" }]`. Omitted units are removed. Regions are [ReCO names](../shared/event-filters.ts), or `unknown`. If a sync fails, rerun it, and never run two at once.

## Deploy to the TV box

From the repository root on your development machine:

```sh
bun run server:deploy
ssh subpager-server
```

Deploy uploads the current working tree, installs production dependencies, then replaces the code and restarts the OpenRC service. Reception pauses during the restart. A failed upload or install leaves the running server unchanged. The box keeps its `.env`, `config.json`, credentials, native tools and `data/`. Git pushes and app releases do not deploy the server.

SSH defaults to the `subpager-server` entry in `~/setup/dotfiles/ssh_config`. Set `SUBPAGER_DEPLOY_HOST` to target another host with the same layout. Press `q` for the shell, then use `logs -f` for live output.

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

The helper restores the root port's power policy when it finishes, but a forced kill after ten seconds cannot guarantee that.

Set `SUBPAGER_USB_RECOVERY=1` in the box's existing `.env` and deploy the server to activate it. Activation requires the normal service restart. Leave the SDR in the separately powered hub. The helper remains outside the writable checkout and must be updated explicitly when its implementation changes.

## Multiple receivers

Every receiver connects directly to the same Firestore project; none is primary. Update all of them together, keep their clocks synchronized, and give each its own `receiverId`, radio settings and data directory. Run only one process per outbox. Receivers without `OPENAI_API_KEY` leave matching to the others.

Each receiver writes a heartbeat once a minute. Maintainers get an alert after two minutes without radio audio or five minutes offline, and another on recovery. Quiet pager traffic is normal, and a disconnected antenna that still produces audio samples cannot be detected. Another receiver must be online to report an outage, so with only one radio, run `bun run start:sync` on a separate always-on machine. When retiring or renaming a receiver, stop it and delete its old `receiverHealth` document.

## Data and recovery

- **Outbox:** each page is written to `data/outbox` before upload, and deleted once Firestore confirms it. Uploads resume after an outage or restart. Files that can't be read or conflict with a stored page are kept with an `.incomplete` or `.rejected` suffix and logged. Copy pending files when moving to another computer.
- **Recordings:** decoded pages are saved as WAV and JSON in `data/clips`, from eight seconds before decoding to four seconds after. They are never uploaded or deleted automatically. Set `clips.enabled` to `false` to disable them.
- **SPIN cache:** `data/spin-candidates.json` holds three days of public incidents, and its `.pending` file holds the reads still to retry. Incidents that appear and disappear while the server is offline can be missed.
- **Alerts:** there is no push queue. An alert is lost if Expo rejects it or the process crashes after storing the page, but the page stays in the feed. Alerts expire after five minutes.

## How pages are processed

1. **Grouping.** Matching pages share one event per Ljubljana calendar day. Long texts tolerate a few decoding errors, but numbers must match. The same RIC within 60 seconds is an echo.
2. **Alerts.** Units paged within three minutes of the first share one notification. A later paging alerts again.
3. **Location.** A model copies the destination from the text. GURS house numbers ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) verify numbered addresses.
4. **SPIN.** A model compares the page with public incidents within 30 minutes, or earlier written reports for follow-ups. With a verified address, the incident must be within 300 metres, or 2 km once it has a written report. Links without a written report are reviewed again when SPIN changes, for up to three days. Rejected links are never reused.

`function` is the transmitted two-bit value, 0–3. It is not a known priority or unit label.

## Development checks

```sh
bun run check
bun run lint
bun run format:check
```
