import { type FC, Fragment, useEffect, useState } from "react";
import { View } from "react-native";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Typography } from "@/components/ui/typography";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";
import { checkForUpdate, type Release, updateUrl } from "@/updates";

interface AppUpdatesProps {
  automatic?: boolean;
}

export const AppUpdates: FC<AppUpdatesProps> = (props) => {
  const { automatic } = props;
  const theme = useTheme();
  const [release, setRelease] = useState<Release>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (automatic)
      void checkForUpdate()
        .then(setRelease)
        .catch(() => {});
  }, [automatic]);

  function close() {
    if (busy) return;
    setRelease(undefined);
    setMessage("");
  }

  async function run() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      if (release) {
        if (await release.install()) setRelease(undefined);
        else setMessage(t("updatePermission"));
      } else {
        const latest = await checkForUpdate();
        if (latest) setRelease(latest);
        else setMessage(t("updateCurrent"));
      }
    } catch {
      setMessage(t(release ? "updateInstallFailed" : "updateCheckFailed"));
      setRelease(undefined);
    }
    setBusy(false);
  }

  if (!updateUrl) return null;
  const action = release ? t("updateInstall") : t("updateCheck");
  const progress = release ? t("updateDownloading") : t("updateChecking");
  return (
    <Fragment>
      {!automatic && (
        <Button variant="outline" disabled={busy} onPress={run}>
          {t("updateCheck")}
        </Button>
      )}
      <Dialog visible={!!release || !!message || busy} onClose={close}>
        <View style={{ gap: theme.spacing.md }}>
          <Typography variant="title">
            {release
              ? t("updateAvailable", { version: release.version })
              : t("updateTitle")}
          </Typography>
          {!!message && <Typography>{message}</Typography>}
          <Button disabled={busy} onPress={run}>
            {busy ? progress : action}
          </Button>
          <Button variant="ghost" disabled={busy} onPress={close}>
            {t("updateClose")}
          </Button>
        </View>
      </Dialog>
    </Fragment>
  );
};
