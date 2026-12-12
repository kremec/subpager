const { withAndroidManifest } = require("expo/config-plugins");

const expoService =
  "expo.modules.notifications.service.ExpoFirebaseMessagingService";
const pagerService = "expo.modules.pagernotifications.PagerMessagingService";

module.exports = function withAndroidPagerNotifications(config) {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;
    manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";
    const application = manifest.application[0];
    application.service = [
      ...(application.service ?? []).filter(
        (service) =>
          ![expoService, pagerService].includes(service.$["android:name"]),
      ),
      { $: { "android:name": expoService, "tools:node": "remove" } },
      {
        $: { "android:name": pagerService, "android:exported": "false" },
        "intent-filter": [
          {
            action: [
              { $: { "android:name": "com.google.firebase.MESSAGING_EVENT" } },
            ],
          },
        ],
      },
    ];
    return config;
  });
};
