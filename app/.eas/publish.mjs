const {
  RELEASE_REPO,
  RELEASE_TOKEN,
  RELEASE_NOTES,
  VERSION,
  IOS_VERSION,
  ANDROID_BUILD,
  IOS_BUILD,
} = process.env;

if (!RELEASE_TOKEN || !/^[\w.-]+\/[\w.-]+$/.test(RELEASE_REPO)) {
  throw new Error(
    "Set RELEASE_REPO and RELEASE_TOKEN in Expo's preview environment",
  );
}
const tag = `v${VERSION}-${ANDROID_BUILD}-${IOS_BUILD}`;
if (VERSION !== IOS_VERSION || !/^v\d+\.\d+\.\d+-\d+-\d+$/.test(tag)) {
  throw new Error("Invalid or mismatched build versions");
}

async function github(url, method = "GET", data) {
  const file = data instanceof Blob;
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${RELEASE_TOKEN}`,
      "Content-Type": file ? "application/octet-stream" : "application/json",
    },
    body: file ? data : JSON.stringify(data),
  });
  if (response.status === 404 && url.endsWith("/releases/latest")) return null;
  if (!response.ok)
    throw new Error(`${method} ${url}: HTTP ${response.status}`);
  return response.json();
}

const repo = `https://api.github.com/repos/${RELEASE_REPO}`;
if (!(await github(repo)).private)
  throw new Error("Release repo must be private");

// A retry of an older publish job must never replace a newer release.
const latest = await github(`${repo}/releases/latest`);
if (latest) {
  const [, android, ios] = latest.tag_name.split("-");
  if (!(
    Number(ANDROID_BUILD) > Number(android) && Number(IOS_BUILD) > Number(ios)
  )) {
    throw new Error(`Build numbers must both exceed ${latest.tag_name}`);
  }
}

const files = [
  ["app.apk", Bun.file(process.argv[2])],
  ["app.ipa", Bun.file(process.argv[3])],
];
for (const [name, file] of files) {
  if (!file.size) throw new Error(`Missing or empty ${name}`);
}

// Keep both binaries hidden until both uploads succeed.
const draft = await github(`${repo}/releases`, "POST", {
  tag_name: tag,
  draft: true,
  body: RELEASE_NOTES?.trim() || "",
});
for (const [name, file] of files) {
  const url = draft.upload_url.split("{")[0];
  const asset = await github(`${url}?name=${name}`, "POST", file);
  if (asset.size !== file.size || asset.state !== "uploaded") {
    throw new Error(`Incomplete upload: ${name}`);
  }
}
await github(draft.url, "PATCH", { draft: false, make_latest: "true" });
