import assert from "node:assert/strict";

const { EXPO_TOKEN, RELEASE_TOKEN, ANDROID_ID, IOS_ID } = process.env;
assert(EXPO_TOKEN && RELEASE_TOKEN, "Missing Expo or GitHub token");
assert(ANDROID_ID && IOS_ID, "Missing Expo build IDs");

const eas = await Bun.file("eas.json").json();
const feedUrl = eas.build.production.env.EXPO_PUBLIC_UPDATE_URL;
const [, owner, app] = new URL(feedUrl).pathname.split("/");
const expoApi = "https://api.expo.dev";

async function send(url, token, body, method = "POST") {
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const res = await fetch(url, { method, headers, body: JSON.stringify(body) });
  assert(res.ok, `${new URL(url).hostname}: HTTP ${res.status}`);
  return res.json();
}

function newBuildNumber(info, previousBuild = 0) {
  assert.equal(info.appIdentifier, `com.subbyte.${app}`);
  assert.match(info.appBuildVersion, /^\d+$/);
  const build = Number(info.appBuildVersion);
  assert(Number.isSafeInteger(build), "Invalid build number");
  assert(build > previousBuild, "Stale build");
  return build;
}

// Both builds must come from the same commit and version.
const { data, errors } = await send(`${expoApi}/graphql`, EXPO_TOKEN, {
  query: `query Release($android: ID!, $ios: ID!) {
    builds {
      android: byId(buildId: $android) {
        ...ReleaseBuild
        gitCommitMessage
        artifacts { buildUrl }
      }
      ios: byId(buildId: $ios) { ...ReleaseBuild app { id } }
    }
  }
  fragment ReleaseBuild on Build {
    gitCommitHash appIdentifier appVersion appBuildVersion
  }`,
  variables: { android: ANDROID_ID, ios: IOS_ID },
});
assert(!errors, "Could not read Expo builds");
const { android, ios } = data.builds;
const { appVersion: version, gitCommitHash: commit } = android;
assert(commit && commit === ios.gitCommitHash, "Mismatched commits");
assert.equal(version, ios.appVersion, "Mismatched versions");
assert.match(version, /^\d+\.\d+\.\d+$/);

const feed = await fetch(`${feedUrl}?t=${Date.now()}`);
assert(feed.ok || feed.status === 404, "Cannot read latest release");
const previous = feed.ok ? await feed.json() : {};
const androidBuild = newBuildNumber(android, previous.android?.build);
const iosBuild = newBuildNumber(ios, previous.ios?.build);

// Check the same links phones open without signing in.
const apkUrl = android.artifacts.buildUrl;
assert(apkUrl.startsWith("https://expo.dev/"), "Unexpected APK URL");
const apk = await fetch(apkUrl, { headers: { Range: "bytes=0-3" } });
await apk.body?.cancel();
const isHtml = /text\/html/i.test(apk.headers.get("content-type"));
assert(apk.ok && !isHtml, "APK is not public");

const manifestUrl = `${expoApi}/v2/projects/${ios.app.id}/builds/${IOS_ID}/manifest.plist`;
const manifest = await fetch(manifestUrl);
assert(manifest.ok, "Cannot download iOS manifest");
assert.match(await manifest.text(), /<plist/, "Invalid iOS manifest");

// Keep the release in draft until update.json is attached.
const [subject, ...body] = (android.gitCommitMessage ?? "").split("\n");
const notes =
  subject.trim() === `feat: v${version}` ? body.join("\n").trim() : "";
const releasesUrl = `https://api.github.com/repos/${owner}/${app}/releases`;
const draft = await send(releasesUrl, RELEASE_TOKEN, {
  tag_name: `v${version}-${androidBuild}-${iosBuild}`,
  target_commitish: commit,
  name: `v${version}`,
  body: notes,
  draft: true,
});
const uploadUrl = `${draft.upload_url.split("{")[0]}?name=update.json`;
const asset = await send(uploadUrl, RELEASE_TOKEN, {
  version,
  notes,
  android: { build: androidBuild, url: apkUrl },
  ios: { build: iosBuild, url: manifestUrl },
});
assert.equal(asset.state, "uploaded");
const publish = { draft: false, make_latest: "true" };
await send(draft.url, RELEASE_TOKEN, publish, "PATCH");
