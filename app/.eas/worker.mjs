// Deploy once per app. Only the Worker can read the private release repository.
const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};

function page(title, content) {
  return new Response(
    `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title><style>body{font:18px system-ui;max-width:24em;margin:10vh auto;padding:1em}
    button,input,a{font:inherit;padding:.6em;margin:.4em 0;display:block}</style>
    <h1>${title}</h1>${content}`,
    { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } },
  );
}

function manifest(url, app, build) {
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>
    <plist version="1.0"><dict><key>items</key><array><dict>
    <key>assets</key><array><dict><key>kind</key><string>software-package</string>
    <key>url</key><string>${url}</string></dict></array>
    <key>metadata</key><dict><key>bundle-identifier</key><string>com.subbyte.${app}</string>
    <key>bundle-version</key><string>${build}</string><key>kind</key><string>software</string>
    <key>title</key><string>${app}</string></dict>
    </dict></array></dict></plist>`,
    { headers: { ...headers, "Content-Type": "text/xml" } },
  );
}

// The OS installer can't attach the app's authorization header.
async function ticket(env, path) {
  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    bytes.encode(env.RELEASE_TOKEN),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    bytes.encode(env.RELEASE_REPO + path),
  );
  return Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export default {
  async fetch(request, env) {
    const { origin, pathname, protocol } = new URL(request.url);
    if (protocol !== "https:")
      return new Response("HTTPS required", { status: 400 });
    const { APP, INVITES, RELEASE_REPO, RELEASE_TOKEN } = env;
    if (
      !["subpager", "subsocial"].includes(APP) ||
      !INVITES ||
      !RELEASE_TOKEN ||
      !RELEASE_REPO
    )
      return new Response("Missing configuration", { status: 503 });

    const github = (path, accept) =>
      fetch(`https://api.github.com/repos/${RELEASE_REPO}/releases/${path}`, {
        redirect: "manual",
        headers: {
          Accept: accept,
          Authorization: `Bearer ${RELEASE_TOKEN}`,
          "User-Agent": APP,
        },
      });
    const asset = pathname.match(
      /^\/(\d+)\/(\d+)\/(\d+)\/([a-f0-9]{64})\/app\.(apk|ipa|plist)$/,
    );
    if (asset) {
      const [, expiry, id, build, signature, ext] = asset;
      const path = `/${expiry}/${id}/${build}`;
      if (
        +expiry <= Date.now() ||
        signature !==
          (await ticket(env, path + (ext === "apk" ? "apk" : "ipa")))
      )
        return new Response("Invalid or expired link", { status: 403 });
      if (ext === "plist")
        return manifest(
          origin + pathname.replace(".plist", ".ipa"),
          APP,
          build,
        );
      const file = await github("assets/" + id, "application/octet-stream");
      const location = file.headers.get("location");
      if (file.status === 302 && location?.startsWith("https://"))
        return new Response(null, {
          status: 302,
          headers: { ...headers, Location: location },
        });
      if (file.status !== 200)
        return new Response("Download unavailable", { status: 502 });
      return new Response(file.body, {
        headers: {
          ...headers,
          "Content-Type":
            ext === "apk"
              ? "application/vnd.android.package-archive"
              : "application/octet-stream",
        },
      });
    }

    if (pathname === "/" && request.method === "GET")
      return page(
        APP,
        `<form method="post"><label>Invite code<input type="password" name="code" required></label>
        <button name="os" value="android">Android</button><button name="os" value="ios">iPhone</button></form>`,
      );
    const form =
      pathname === "/" && request.method === "POST"
        ? await request.formData().catch(() => null)
        : null;
    if (pathname === "/" && !form)
      return new Response("Invalid form", { status: 400 });
    const os =
      form?.get("os") ?? pathname.match(/^\/latest\/(android|ios)$/)?.[1];
    if (os !== "ios" && os !== "android")
      return new Response("Not found", { status: 404 });
    const code = form
      ? String(form.get("code") ?? "").trim()
      : request.headers.get("Authorization")?.match(/^Bearer (\S+)$/)?.[1];
    if (!code || code.length < 20 || !INVITES.split(/[,\s]+/).includes(code))
      return new Response("Invalid invite code", { status: 401, headers });

    const response = await github("latest", "application/vnd.github+json");
    if (!response.ok)
      return new Response("Release unavailable", { status: 503 });
    const release = await response.json();
    const tag = release.tag_name.match(/^v(\d+\.\d+\.\d+)-(\d+)-(\d+)$/);
    const ios = os === "ios";
    const file = release.assets.find(
      (a) => a.name === (ios ? "app.ipa" : "app.apk"),
    );
    if (!file || !tag) return new Response("Invalid release", { status: 502 });
    const build = Number(tag[ios ? 3 : 2]);
    const path = `/${Date.now() + 30 * 60_000}/${file.id}/${build}`;
    const url = `${origin}${path}/${await ticket(env, path + (ios ? "ipa" : "apk"))}/app.${ios ? "plist" : "apk"}`;
    if (form) {
      const href = ios
        ? "itms-services://?action=download-manifest&url=" +
          encodeURIComponent(url)
        : url;
      return page(
        APP,
        `<a href="${href}">Install ${tag[1]}</a>
        After installing, choose Check for updates in the app and enter your invite code once to enable update checks.`,
      );
    }
    return Response.json(
      {
        version: tag[1],
        build,
        notes: (release.body ?? "").slice(0, 400),
        url,
      },
      { headers },
    );
  },
};
