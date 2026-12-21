# Subpager

One repository for the Expo mobile app, Bun radio receiver and Firebase configuration.

- [app/](app/README.md): Android/iOS app, live feed and offline SQLite cache.
- [server/](server/README.md): POCSAG receiver, local recordings, durable outbox, push delivery and location extraction.
- Root Firebase files: Firestore security rules and indexes.

## Install and check

```sh
bun install
sh .githooks/pre-commit
```

`bun install` registers the pre-commit checks for both workspaces. Run it in the main checkout, since Git resolves the included config relative to `.git/config`. If this clone previously used `core.hooksPath = .githooks`, remove that old registration once with `git config --local --unset core.hooksPath '^\.githooks$'` after `git hook list pre-commit` shows `subpager-quality`.

Bun workspaces share one lockfile. Dependencies use a hoisted install so native Expo modules have one installation. Each workspace keeps its own dependencies and TypeScript configuration. The receiver can install only its production dependencies with `bun install --filter subpager-server --production --frozen-lockfile` from a clean checkout.

## Run

```sh
bun run start         # Expo development server
bun run server:start  # radio receiver and background workers
bun run server:deploy # deploy server changes to the TV box
```

Use one receiver process per local outbox. See [multiple receivers](server/README.md#multiple-receivers) for regional hosts. Server commands run from `server/`, so its ignored `.env`, `config.json`, `bin/` and `data/` remain local to that directory. See the workspace READMEs for configuration and hardware commands.

## Firebase

Firestore is the sole backend database. Firebase Auth identifies devices. The app uses the client SDK; the receiver uses private Admin credentials. Deploy rules and indexes from this directory:

```sh
bunx firebase-tools deploy --only firestore --project subpager-subbyte
```

This command affects live access and indexes. Changing repository files alone does not deploy them.

## Internal releases

[Internal Android and iOS releases](app/README.md#internal-releases) run on app changes to `main`. Keep the EAS GitHub connection rooted at `app/`. The receiver deploys separately.

The root `.easignore` excludes the receiver directory from build uploads except for its workspace manifest. The public Firebase client configuration comes from the existing EAS file variable or ignored `app/google-services.json` for local uploads.

## Branches and commits

Use `develop` for ongoing work and PRs, and `main` for releases. Branch from `develop`, use short Conventional Commit titles such as `fix(app): preserve the feed scroll position`, and title release commits `feat: vX.Y.Z`.

The monorepo preserves both original histories. The app and receiver snapshots imported during the migration are `80fed3f` and `92ade0a`, respectively.

## License

This project is source available under the [Sustainable Use License, version 1.0](LICENSE.md).
