import assert from "node:assert/strict";

import eas from "../eas.json";

const { EXPO_TOKEN, RELEASE_TOKEN, ANDROID_ID, IOS_ID } = process.env;
assert(
  EXPO_TOKEN && RELEASE_TOKEN && ANDROID_ID && IOS_ID,
  "Missing release configuration",
);
const updateUrl = eas.build.production.env.EXPO_PUBLIC_UPDATE_URL;
const [, owner, app] = new URL(updateUrl).pathname.split("/");

async function request(url, data, token = RELEASE_TOKEN, method = "POST") {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
  assert(response.ok, `${new URL(url).hostname}: HTTP ${response.status}`);
  return response.json();
}

const query = `query Release($android: ID!, $ios: ID!) {
  builds {
    android: byId(buildId: $android) { gitCommitHash appIdentifier appVersion appBuildVersion artifacts { buildUrl } }
    ios: byId(buildId: $ios) { gitCommitHash appIdentifier appVersion appBuildVersion app { id } }
  }
}`;
const variables = { android: ANDROID_ID, ios: IOS_ID };
const expo = "https://api.expo.dev";
const result = await request(
  `${expo}/graphql`,
  { query, variables },
  EXPO_TOKEN,
);
assert(!result.errors, "Could not read Expo builds");
const { android, ios } = result.data.builds;
const version = android.appVersion;
assert(/^\d+\.\d+\.\d+$/.test(version), "Invalid version");
assert(version === ios.appVersion, "Mismatched versions");

const commit = android.gitCommitHash;
assert(commit && commit === ios.gitCommitHash, "Mismatched build commits");

const current = await fetch(`${updateUrl}?t=${Date.now()}`);
assert(current.ok || current.status === 404, "Cannot read latest release");
const previous = current.ok ? await current.json() : {};

function artifact(os, url) {
  const info = result.data.builds[os];
  assert(info.appIdentifier === `com.subbyte.${app}`, "Mismatched app");
  assert(/^\d+$/.test(info.appBuildVersion), "Expected integer build");
  const build = Number(info.appBuildVersion);
  assert(
    Number.isSafeInteger(build) && build > (previous[os]?.build ?? 0),
    "Build numbers must increase",
  );
  return { build, url };
}

const apk = android.artifacts?.buildUrl;
const plist = `${expo}/v2/projects/${ios.app.id}/builds/${IOS_ID}/manifest.plist`;

// Check both links without credentials before publishing the update.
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

const release = {
  version,
  android: artifact("android", apk),
  ios: artifact("ios", plist),
};

// Keep the previous update live until the new file is uploaded.
const draft = await request(
  `https://api.github.com/repos/${owner}/${app}/releases`,
  {
    tag_name: `v${version}-${release.android.build}-${release.ios.build}`,
    target_commitish: commit,
    name: `v${version}`,
    draft: true,
  },
);
const upload = draft.upload_url.split("{")[0];
const asset = await request(`${upload}?name=update.json`, release);
assert(asset.state === "uploaded", "Incomplete update file");
await request(
  draft.url,
  { draft: false, make_latest: "true" },
  RELEASE_TOKEN,
  "PATCH",
);
