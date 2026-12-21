# Internal releases

Push to `main` to build an APK and Ad Hoc IPA with EAS. Once both succeed,
the workflow updates one unlisted JSON file. The app checks it on launch
or when you tap **Check for updates**. The OS confirms installation.

## First release

1. Create a [secret gist](https://gist.github.com/) named `subpager.json`
   containing `{}`. Keep it unlisted. Set these [EAS project variables](https://docs.expo.dev/eas/environment-variables/):
   - **production and preview**: one `EXPO_PUBLIC_UPDATE_URL` (sensitive) set to
     `https://gist.githubusercontent.com/OWNER/GIST_ID/raw/subpager.json`
     (no revision hash). Keep it stable across releases.
   - **preview only**: `GIST_TOKEN` (secret), a GitHub token with Gists read/write.
     The publish job uses preview; app builds use production. EAS supplies its own Expo token.
2. Connect GitHub in EAS and allow unauthenticated access to internal builds.
   Join the Apple Developer Program. In the app directory, register the intended
   iPhones, configure Ad Hoc signing for `com.subbyte.subpager` and preserve the
   existing Android keystore. Back it up.

   ```sh
   eas device:create
   eas credentials:configure-build -p ios -e production
   eas credentials:configure-build -p android -e production
   ```

3. Use `bun run eas:build` to test installation. Update checks need the first
   successful workflow run. After that, send friends
   the platform's **EAS build link**. Share the registration link only with
   new iPhone testers. [Unlisted links](https://docs.expo.dev/build/internal-distribution/)
   can be forwarded. Anyone with the feed can download both files, including
   the device IDs in the IPA. Only listed iPhones can install it. Android
   allows anyone with the APK to install it.

## Maintenance

- Use `X.Y.Z` in `app.config.ts` and whole numbers for both EAS build counters.
  EAS increments them even for same-version rebuilds. [Expo keeps artifacts](https://expo.dev/security)
  for up to 90 days. If a download expires, run
  `eas workflow:run .eas/workflows/release.yml` from a clean checkout of `main`.
  On Android, allow installs from this app if prompted and tap Update again.
- Add an iPhone with `eas device:create`, then refresh the profile in
  `eas credentials -p ios` before rebuilding. CI reuses the approved list.
  Renew the Apple membership, certificate, profiles and GitHub token before
  expiry. Install the new build before the previous profile expires; if the
  app stops launching, use the new EAS install link.

## Subpager specifics

Use `app/` as the EAS project root. The workflow ignores server-only and Markdown-only
changes; run it manually for lockfile-only releases. Keep the Firebase client file
and FCM credential; set up the Apple push key in EAS and test delivery on a phone.
When EAS asks, also register the notification extension
`com.subbyte.subpager.pager-notification-content` with its own Ad Hoc profile
for the same devices. Refresh both profiles together.
A Play install must be removed before the first
direct APK. The new device identity needs fresh approval; local cache and settings
are lost. See [push delivery](README.md#push-delivery).
