import { test, expect } from "bun:test";

import worker from "./worker.mjs";

test("private release checks and installer links are scoped to one asset", async () => {
  const token = "test-private-token";
  const env = {
    APP: "subpager",
    RELEASE_REPO: "owner/private",
    RELEASE_TOKEN: token,
    INVITES: "invite-for-this-friend",
  };
  const origin = "https://updates.example.org";
  const send = (path, init) =>
    worker.fetch(new Request(new URL(path, origin), init), env);
  const auth = { headers: { Authorization: "Bearer " + env.INVITES } };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    expect(options.headers.Authorization).toBe("Bearer " + token);
    expect(options.redirect).toBe("manual");
    if (url.endsWith("/latest"))
      return Response.json({
        tag_name: "v1.2.3-15-6",
        body: "Fix reminders",
        assets: [
          { name: "app.apk", id: 12 },
          { name: "app.ipa", id: 13 },
        ],
      });
    if (url.endsWith("/assets/12"))
      return Response.redirect("https://cdn.example.org/download", 302);
    if (url.endsWith("/assets/13")) return new Response("ipa");
    throw new Error("Unexpected request");
  };
  try {
    expect((await send("/latest/android")).status).toBe(401);
    const android = await (await send("/latest/android", auth)).json();
    expect(android.build).toBe(15);
    const redirect = await send(android.url);
    expect(redirect.headers.get("cache-control")).toContain("no-store");
    expect(redirect.headers.get("referrer-policy")).toBe("no-referrer");
    expect(redirect.headers.get("location")).toBe(
      "https://cdn.example.org/download",
    );
    expect((await send(android.url.replace("/12/", "/13/"))).status).toBe(403);
    const ios = await (await send("/latest/ios", auth)).json();
    expect(ios.build).toBe(6);
    const xml = await (await send(ios.url)).text();
    const ipa = ios.url.replace(".plist", ".ipa");
    expect(xml).toContain(ipa);
    expect(xml).toContain("com.subbyte.subpager");
    expect(xml).not.toContain(token);
    expect(xml).not.toContain(env.INVITES);
    expect(await (await send(ipa)).text()).toBe("ipa");
    const install = await send("/", {
      method: "POST",
      body: new URLSearchParams({ os: "ios", code: env.INVITES }),
    });
    const page = await install.text();
    expect(page).toContain("itms-services://?action=download-manifest&url=");
    expect(page).toContain(">Install 1.2.3</a>");
    expect(
      (await send("http://updates.example.org/latest/android", auth)).status,
    ).toBe(400);
    expect((await send("/", { method: "POST", body: "invalid" })).status).toBe(
      400,
    );
    globalThis.fetch = async () => new Response(null, { status: 302 });
    expect((await send(android.url)).status).toBe(502);
    env.INVITES = "";
    expect((await send("/latest/android", auth)).ok).toBe(false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
