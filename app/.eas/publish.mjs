import assert from "node:assert/strict";

const { EXPO_TOKEN, RELEASE_TOKEN, ANDROID_ID, IOS_ID } = process.env;
assert(EXPO_TOKEN && RELEASE_TOKEN && ANDROID_ID && IOS_ID);
const eas = await Bun.file("eas.json").json();
const feed = eas.build.production.env.EXPO_PUBLIC_UPDATE_URL;
const [, owner, app] = new URL(feed).pathname.split("/");
const releases = `https://api.github.com/repos/${owner}/${app}/releases`;
const expo = "https://api.expo.dev";
const graphql = `${expo}/graphql`;

async function send(url, data, method = "POST") {
  const token = url === graphql ? EXPO_TOKEN : RELEASE_TOKEN;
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

const result = await send(graphql, {
  query: `query Release($android: ID!, $ios: ID!) {
    builds {
      android: byId(buildId: $android) { gitCommitHash appIdentifier appVersion appBuildVersion artifacts { buildUrl } }
      ios: byId(buildId: $ios) { gitCommitHash appIdentifier appVersion appBuildVersion app { id } }
    }
  }`,
  variables: { android: ANDROID_ID, ios: IOS_ID },
});
assert(!result.errors, "Could not read Expo builds");
const { android, ios } = result.data.builds;
const { appVersion: version, gitCommitHash: commit } = android;
assert(commit && commit === ios.gitCommitHash, "Mismatched commits");
assert(/^\d+\.\d+\.\d+$/.test(version) && version === ios.appVersion);

const current = await fetch(`${feed}?t=${Date.now()}`);
assert(current.ok || current.status === 404, "Cannot read latest release");
const previous = current.ok ? await current.json() : {};

function artifact(platform, url) {
  const info = result.data.builds[platform];
  assert.equal(info.appIdentifier, `com.subbyte.${app}`);
  const build = Number(info.appBuildVersion);
  assert(Number.isSafeInteger(build) && /^\d+$/.test(info.appBuildVersion));
  assert(build > (previous[platform]?.build ?? 0), "Stale build");
  return { build, url };
}

const apk = android.artifacts.buildUrl;
const plist = `${expo}/v2/projects/${ios.app.id}/builds/${IOS_ID}/manifest.plist`;
const release = {
  version,
  android: artifact("android", apk),
  ios: artifact("ios", plist),
};

// Verify both links anonymously before announcing the release.
assert(apk.startsWith("https://expo.dev/"));
const res = await fetch(apk, { headers: { Range: "bytes=0-3" } });
await res.body?.cancel();
assert(res.ok && !res.headers.get("content-type")?.match(/text\/html/i));
const manifest = await fetch(plist);
assert(manifest.ok && (await manifest.text()).includes("<plist"));

const draft = await send(releases, {
  tag_name: `v${version}-${release.android.build}-${release.ios.build}`,
  target_commitish: commit,
  name: `v${version}`,
  draft: true,
});
const upload = draft.upload_url.split("{")[0];
const asset = await send(`${upload}?name=update.json`, release);
assert.equal(asset.state, "uploaded");
await send(draft.url, { draft: false, make_latest: "true" }, "PATCH");
