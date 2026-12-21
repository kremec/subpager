const {
  EXPO_TOKEN,
  GIST_TOKEN,
  EXPO_PUBLIC_UPDATE_URL,
  ANDROID_ID,
  IOS_ID,
  RELEASE_NOTES,
} = process.env;
const match = EXPO_PUBLIC_UPDATE_URL?.match(
  /^https:\/\/gist\.githubusercontent\.com\/([\w-]+)\/([a-f0-9]{32})\/raw\/([\w-]+)\.json$/,
);
if (!match || !EXPO_TOKEN || !GIST_TOKEN)
  throw new Error("Missing release configuration");
const [, owner, id, app] = match;
const filename = app + ".json";

async function gist(files) {
  const response = await fetch("https://api.github.com/gists/" + id, {
    method: files ? "PATCH" : "GET",
    headers: {
      Authorization: "Bearer " + GIST_TOKEN,
      "Content-Type": "application/json",
    },
    body: files && JSON.stringify({ files }),
  });
  if (!response.ok) throw new Error("Gist HTTP " + response.status);
  return response.json();
}

const current = await gist();
if (
  current.public !== false ||
  current.owner.login !== owner ||
  !current.files[filename]
)
  throw new Error("Expected an unlisted app gist");
const previous = JSON.parse(current.files[filename].content);

const response = await fetch("https://api.expo.dev/graphql", {
  method: "POST",
  headers: {
    Authorization: "Bearer " + EXPO_TOKEN,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    query: `query Release($android: ID!, $ios: ID!) {
      builds {
        android: byId(buildId: $android) { appIdentifier appVersion appBuildVersion artifacts { buildUrl } }
        ios: byId(buildId: $ios) { appIdentifier appVersion appBuildVersion app { id } }
      }
    }`,
    variables: { android: ANDROID_ID, ios: IOS_ID },
  }),
});
const { data, errors } = await response.json();
if (!response.ok || errors) throw new Error("Could not read Expo builds");
const { android, ios } = data.builds;
const version = android.appVersion;
if (
  !/^\d+\.\d+\.\d+$/.test(version) ||
  version !== ios.appVersion ||
  android.appIdentifier !== "com.subbyte." + app ||
  android.appIdentifier !== ios.appIdentifier ||
  !android.artifacts.buildUrl?.startsWith("https://expo.dev/")
)
  throw new Error("Invalid or mismatched builds");

const release = {
  version,
  notes: RELEASE_NOTES?.trim() || "",
  android: {
    build: Number(android.appBuildVersion),
    url: android.artifacts.buildUrl,
  },
  ios: {
    build: Number(ios.appBuildVersion),
    url: `https://api.expo.dev/v2/projects/${ios.app.id}/builds/${IOS_ID}/manifest.plist`,
  },
};
for (const os of ["android", "ios"]) {
  if (!(release[os].build > (previous[os]?.build ?? 0)))
    throw new Error("Both build numbers must increase");
}
await gist({ [filename]: { content: JSON.stringify(release) } });
