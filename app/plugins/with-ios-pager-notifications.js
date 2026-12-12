const { copyFile, mkdir } = require("node:fs/promises");
const { join } = require("node:path");
const { IOSConfig, withXcodeProject } = require("expo/config-plugins");

const targetName = "PagerNotificationContent";
const source = "NotificationViewController.swift";
const plist = "Info.plist";
const { getBuildConfigurationsForListId } = IOSConfig.XcodeUtils;

module.exports = function withIosPagerNotifications(config) {
  const bundleIdentifier = `${config.ios.bundleIdentifier}.pager-notification-content`;
  const extra = (config.extra ??= {});
  const eas = (extra.eas ??= {});
  const build = (eas.build ??= {});
  const experimental = (build.experimental ??= {});
  const ios = (experimental.ios ??= {});
  ios.appExtensions = [
    ...(ios.appExtensions ?? []).filter(
      (extension) => extension.targetName !== targetName,
    ),
    { targetName, bundleIdentifier, entitlements: {} },
  ];

  return withXcodeProject(config, async (config) => {
    const project = config.modResults;
    const application = project.getTarget("com.apple.product-type.application");
    let target = project.pbxTargetByName(targetName);
    if (!target) {
      // node-xcode wires the new product into the first (app) target's
      // PlugIns copy phase and adds an app → extension dependency if the
      // dependency sections exist.
      const objects = project.hash.project.objects;
      objects.PBXContainerItemProxy ??= {};
      objects.PBXTargetDependency ??= {};
      const { uuid, pbxNativeTarget } = project.addTarget(
        targetName,
        "app_extension",
        targetName,
        bundleIdentifier,
      );
      target = pbxNativeTarget;
      // Keep the simple target name unquoted for subsequent Expo/EAS lookups.
      target.name = targetName;
      target.productName = targetName;
      project.pbxNativeTargetSection()[`${uuid}_comment`] = targetName;
      const group = project.addPbxGroup([], targetName, targetName);
      const { firstProject } = project.getFirstProject();
      project.getPBXGroupByKey(firstProject.mainGroup).children.push({
        value: group.uuid,
        comment: targetName,
      });
      project.addBuildPhase([], "PBXSourcesBuildPhase", "Sources", uuid);
      project.addSourceFile(source, { target: uuid }, group.uuid);
      project.addFile(plist, group.uuid);
    }

    const applicationConfigurations = getBuildConfigurationsForListId(
      project,
      application.target.buildConfigurationList,
    );
    for (const [, configuration] of getBuildConfigurationsForListId(
      project,
      target.buildConfigurationList,
    )) {
      const host = applicationConfigurations.find(
        ([, candidate]) => candidate.name === configuration.name,
      )[1].buildSettings;
      Object.assign(configuration.buildSettings, {
        APPLICATION_EXTENSION_API_ONLY: "YES",
        CLANG_ENABLE_MODULES: "YES",
        CURRENT_PROJECT_VERSION: config.ios.buildNumber ?? "1",
        INFOPLIST_FILE: `${targetName}/${plist}`,
        IPHONEOS_DEPLOYMENT_TARGET: host.IPHONEOS_DEPLOYMENT_TARGET,
        MARKETING_VERSION: config.version ?? "1.0.0",
        // iOS loads the extension context dynamically, so Swift can strip the framework.
        OTHER_LDFLAGS:
          '"$(inherited) -Wl,-needed_framework,UserNotificationsUI"',
        PRODUCT_BUNDLE_IDENTIFIER: bundleIdentifier,
        SWIFT_VERSION: "5.0",
        TARGETED_DEVICE_FAMILY: host.TARGETED_DEVICE_FAMILY,
        ...(host.DEVELOPMENT_TEAM
          ? { DEVELOPMENT_TEAM: host.DEVELOPMENT_TEAM }
          : {}),
      });
    }

    const directory = join(config.modRequest.platformProjectRoot, targetName);
    await mkdir(directory, { recursive: true });
    await Promise.all(
      [source, plist].map((file) =>
        copyFile(
          join(__dirname, "pager-notifications-ios", file),
          join(directory, file),
        ),
      ),
    );
    return config;
  });
};
