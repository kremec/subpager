import { $ } from "bun";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const files = [
  "package.json",
  "bun.lock",
  "app/package.json",
  "app/patches",
  "shared",
  "server/package.json",
  "server/tsconfig.json",
  "server/src",
  "server/scripts",
];

const deploy = `
set -eu
umask 077
cd "$HOME/subpager"
target="$PWD"
test -d app
test -f server/.env
stage=$(mktemp -d "$HOME/.subpager-deploy.XXXXXX")
trap 'rm -rf "$stage"' EXIT
tar -xzf - -C "$stage"
cd "$stage"
bun install --filter subpager-server --production --frozen-lockfile --ignore-scripts

# Validate the staged version against the host's .env before interrupting reception.
(cd "$target/server" && bun "$stage/server/src/index.ts" --check-config)
doas rc-service subpager stop
for path in server/src server/scripts server/node_modules node_modules app/patches shared; do
  rm -rf "$target/$path"
  if [ -e "$stage/$path" ]; then
    mv "$stage/$path" "$target/$path"
  fi
done
cp package.json bun.lock "$target/"
cp server/package.json server/tsconfig.json "$target/server/"
cp app/package.json "$target/app/"
doas rc-service subpager start
doas rc-service subpager status
`;

const [host, ...extra] = Bun.argv.slice(2);
if (!host || extra.length || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(host))
  throw new Error("Usage: bun run server:deploy HOST");
await $`bun run check`.cwd(resolve(root, "server"));
console.log(`Deploying server to ${host}...`);
const archive = await $`tar -czf - -C ${root} ${files}`.arrayBuffer();
await $`ssh -T -o BatchMode=yes -o ConnectTimeout=10 ${host} ${deploy} < ${archive}`;
console.log(`Deployed. Run ssh ${host} to view startup logs.`);
