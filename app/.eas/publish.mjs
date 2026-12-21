import assert from "node:assert/strict";

const { EXPO_TOKEN, GIST_TOKEN, ANDROID_ID, IOS_ID } = process.env;
const match = process.env.EXPO_PUBLIC_UPDATE_URL?.match(
  /^https:\/\/gist\.githubusercontent\.com\/([\w-]+)\/([a-f0-9]{32})\/raw\/([\w-]+)\.json$/,
);
assert(match && EXPO_TOKEN && GIST_TOKEN, "Missing release configuration");
const [, owner, id, app] = match;
const gist = `https://api.github.com/gists/${id}`;
const filename = `${app}.json`;

async function request(url, token, method = "GET", data) {
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
  assert(res.ok, `Release API: HTTP ${res.status}`);
  return res.json();
}

const current = await request(gist, GIST_TOKEN);
assert(current.public === false, "Expected an unlisted gist");
assert(current.owner.login === owner && current.files[filename], "Wrong gist");
const previous = JSON.parse(current.files[filename].content);

const query = `query Release($android: ID!, $ios: ID!) {
  builds {
    android: byId(buildId: $android) { appIdentifier appVersion appBuildVersion artifacts { buildUrl } }
    ios: byId(buildId: $ios) { appIdentifier appVersion appBuildVersion app { id } }
  }
}`;
const variables = { android: ANDROID_ID, ios: IOS_ID };
const expo = "https://api.expo.dev";
const result = await request(`${expo}/graphql`, EXPO_TOKEN, "POST", {
  query,
  variables,
});
assert(!result.errors, "Could not read Expo builds");
const { android, ios } = result.data.builds;
const version = android.appVersion;
assert(/^\d+\.\d+\.\d+$/.test(version), "Invalid version");
assert(version === ios.appVersion, "Mismatched versions");

function artifact(os, url) {
  const info = result.data.builds[os];
  const value = info.appBuildVersion;
  const build = Number(value);
  assert(info.appIdentifier === `com.subbyte.${app}`, "Mismatched app");
  assert(
    /^\d+$/.test(value) && Number.isSafeInteger(build),
    "Expected integer build",
  );
  assert(build > (previous[os]?.build ?? 0), "Build numbers must increase");
  return { build, url };
}

const apk = android.artifacts?.buildUrl;
const plist = `${expo}/v2/projects/${ios.app.id}/builds/${IOS_ID}/manifest.plist`;
const release = {
  version,
  android: artifact("android", apk),
  ios: artifact("ios", plist),
};

// Check both links without credentials before replacing the feed.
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

const files = { [filename]: { content: JSON.stringify(release) } };
await request(gist, GIST_TOKEN, "PATCH", { files });
