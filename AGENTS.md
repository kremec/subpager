# Project instructions

Use Bun and TypeScript. Keep the smallest clear solution and follow the existing patterns in each workspace.

- `app/` contains the Expo mobile app. Follow its AGENTS.md for React and TypeScript conventions.
- `server/` contains the radio receiver and background workers. Follow its AGENTS.md for receiver safety and testing.
- Firestore rules, indexes and Firebase CLI configuration live at the repository root.
- Install dependencies at the root with `bun install`. Keep one root lockfile.
- The root pre-commit hook checks both workspaces. Add tests only when there is a concrete need.
- When agents share a checkout, assign one to run the full checks for each revision. Share results with reviewers and run focused probes in parallel. Stagger local native builds on the same host.
- Run Expo and EAS commands from `app/`. Keep the existing EAS project, package identifiers and signing credentials.
- Keep server secrets, configuration, decoder binaries, recordings and the outbox out of Git and EAS uploads.
- For routine verification, do not start services, builds, deployments or real notifications. The only exceptions are the local Expo/Metro server and development builds described in `app/AGENTS.md`.
- Preserve concurrent changes. App and server protocol changes should be reviewed together.
