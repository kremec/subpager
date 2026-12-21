# Private releases

Push to `main` to build both native apps in EAS. The workflow publishes a single
GitHub Release only when the APK and Ad Hoc IPA are ready. Neither goes to a store.
Use a **separate private repository and Worker per app**; both source repos are public.

## Before the first release

1. Create a private GitHub repository **with a README** and no source, for example
   `YOUR_ACCOUNT/subpager-releases`. Create two fine-grained tokens restricted to
   this repo: Contents read/write for publishing and Contents read-only for downloading.
2. In Cloudflare Workers create an HTTPS Worker, paste [worker.mjs](.eas/worker.mjs)
   as the module and deploy. Set these variables and secrets, then deploy again:
   - `APP`: `subpager`; `RELEASE_REPO`: `YOUR_ACCOUNT/subpager-releases`.
   - Secret `RELEASE_TOKEN`: **read-only** token.
   - Secret `INVITES`: comma-separated codes. Generate one per person with
     `openssl rand -hex 16` (minimum 20 characters). Remove a code to stop new
     checks and downloads. Issued links can remain usable until they expire;
     this does not disable installed apps or revoke access to their data.
3. In the linked EAS project, disable **Unauthenticated access to internal builds**.
   Set project variables in these [environments](https://docs.expo.dev/eas/environment-variables/):
   - **production**: `EXPO_PUBLIC_UPDATE_URL` = the Worker's HTTPS origin, no path.
   - **preview** (reserved for publishing): `RELEASE_REPO` as above and
     `RELEASE_TOKEN` (secret, **read/write**). Never put tokens or invite codes in
     `EXPO_PUBLIC_*`, Git, or release notes. The preview build profile uses the
     production environment, not the publishing secrets.
4. Sign in to EAS and enroll in the Apple Developer Program. Run the following
   from the app directory. Register the intended iPhones with the link from
   `eas device:create`. When configuring iOS, choose the correct team,
   register `com.subbyte.subpager`, and include those devices in the Ad Hoc profile.

   ```sh
   eas device:create
   eas credentials:configure-build -p ios -e production
   eas credentials:configure-build -p android -e production
   ```

   Keep and securely back up the existing EAS Android keystore. Future direct
   updates must keep that signer and package ID. Verify the EAS GitHub connection
   and project root. Both platforms need working credentials before publishing.

5. For a private dry run, run `bun run eas:build` on a trusted checkout. This
   consumes builds but does not publish to GitHub. Verify both installs.
   To test the full release from the intended commit, run
   `eas workflow:run .eas/workflows/release.yml` or release via `main`.

Run `bun test ./.eas/worker.test.mjs` from the app directory to verify private links locally.

## Installation and maintenance

- Share the Worker root URL and an individual invite code. Open it in Safari
  on a registered iPhone or an Android browser. Enter the code, choose the
  platform and tap Install. In the app, tap **Check for updates** and enter
  the code once to enable startup checks. Android may ask to allow this app
  as an install source; return and tap Update again. The OS confirms installs.
- Keep the version in `app.config.ts` numeric (`X.Y.Z`). The release commit
  message supplies the notes. EAS increases both native build counters remotely;
  the app checks its own platform's counter even if the display version stays
  the same. A failed publish may leave a draft. Rerun the whole workflow for
  fresh counters. To roll back, release the previous code with higher counters.
- Adding an iPhone? Register it and refresh the profile in `eas credentials -p ios`
  before the next build. CI [reuses the existing device list](https://docs.expo.dev/build/internal-distribution/).
  Calendar the earliest profile, certificate, developer membership and token
  expiration. Renew early, rebuild and have everyone install before the old
  profile expires. If the app no longer launches, use the Worker URL again.
- Test on a registered iPhone and Android device: install build A, save data,
  publish B, confirm the update prompt, cancel, check manually, install, and
  verify data remains and the next check reports current.

## Subpager specifics

Use `app/` as the EAS project root. The workflow ignores server-only and Markdown-only
changes; run it manually for lockfile-only releases. Keep the Firebase client file
and FCM credential; set up the Apple push key in EAS and test delivery on a phone.
When EAS asks, also register the notification extension
`com.subbyte.subpager.pager-notification-content` with its own Ad Hoc profile
for the same devices. Refresh both profiles together.
The invite grants downloads only. A Play install must be removed before the first
direct APK. The new device identity needs fresh approval; local cache and settings
are lost. See [push delivery](README.md#push-delivery).
