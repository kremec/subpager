# Project instructions

Use Bun and TypeScript. Keep zero runtime npm dependencies unless a concrete need justifies one. Keep files in kebab-case and use built-in APIs. Never change host drivers, run radio surveys, send real push alerts, start services or deploy as part of routine checks. Run `bun run check`, `bun run lint` and `bun run format:check`. Do not claim RF reception or mobile push works without hardware evidence.

- For a server-only review in a fresh worktree, run `bun install --filter subpager-server --frozen-lockfile --ignore-scripts` at the repository root. Use the full root install before committing or checking app or shared changes.
