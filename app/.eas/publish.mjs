import { $ } from "bun";
import assert from "node:assert/strict";

const { EXPO_TOKEN, ANDROID_ID, IOS_ID } = process.env;
const feeds = {
  android: new URL(process.env.ANDROID_UPDATE_URL),
  ios: new URL(process.env.IOS_UPDATE_URL),
};
const domain = feeds.android.hostname.split(".")[0];
const app = domain.split("-")[0];
assert(feeds.android.origin === feeds.ios.origin, "Mismatched feed hosts");

const query = `query Release($android: ID!, $ios: ID!) {
  builds {
    android: byId(buildId: $android) { appIdentifier appVersion appBuildVersion artifacts { buildUrl } }
    ios: byId(buildId: $ios) { appIdentifier appVersion appBuildVersion app { id } }
  }
}`;
const variables = { android: ANDROID_ID, ios: IOS_ID };
const expo = "https://api.expo.dev";
const response = await fetch(`${expo}/graphql`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${EXPO_TOKEN}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ query, variables }),
});
assert(response.ok, "Expo API unavailable");
const result = await response.json();
assert(!result.errors, "Could not read Expo builds");
const { android, ios } = result.data.builds;
const version = android.appVersion;
assert(/^\d+\.\d+\.\d+$/.test(version), "Invalid version");
assert(version === ios.appVersion, "Mismatched versions");

const dir = `.expo/${crypto.randomUUID()}`;

async function stage(os, url) {
  const feed = feeds[os];
  assert(feed.pathname.startsWith(`/${os}-`), "Wrong platform update URL");
  const current = await fetch(feed, {
    headers: { "Cache-Control": "no-cache" },
  });
  assert(current.ok, "Cannot read the current release");
  const previous = await current.json();
  const info = result.data.builds[os];
  const value = info.appBuildVersion;
  const build = Number(value);
  assert(info.appIdentifier === `com.subbyte.${app}`, "Mismatched app");
  assert(
    /^\d+$/.test(value) && Number.isSafeInteger(build),
    "Expected integer build",
  );
  assert(build > (previous.build ?? 0), "Build numbers must increase");
  await Bun.write(
    `${dir}${feed.pathname}`,
    JSON.stringify({ version, build, url }),
  );
}

const apk = android.artifacts?.buildUrl;
const plist = `${expo}/v2/projects/${ios.app.id}/builds/${IOS_ID}/manifest.plist`;

// Check both links without credentials before publishing either file.
assert(apk?.startsWith("https://expo.dev/"), "Invalid APK URL");
const res = await fetch(apk, { headers: { Range: "bytes=0-3" } });
await res.body?.cancel();
const type = res.headers.get("content-type")?.toLowerCase();
assert(res.ok && !type?.includes("text/html"), "APK unavailable without login");
const manifest = await fetch(plist);
assert(
  manifest.ok && (await manifest.text()).includes("<plist"),
  "iOS manifest unavailable without login",
);

await Promise.all([stage("android", apk), stage("ios", plist)]);
await $`bunx eas-cli@28.5.0 deploy --prod --non-interactive --dev-domain ${domain} --export-dir ${dir}`;
