import { type FC, Fragment, useEffect, useState } from "react";
import { View } from "react-native";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Typography } from "@/components/ui/typography";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";
import {
  checkForUpdate,
  installUpdate,
  type Release,
  updatesEnabled,
} from "@/updates";

interface AppUpdatesProps {
  automatic?: boolean;
}

export const AppUpdates: FC<AppUpdatesProps> = (props) => {
  const { automatic } = props;
  const theme = useTheme();
  const [visible, setVisible] = useState(false);
  const [release, setRelease] = useState<Release>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!automatic || !updatesEnabled) return;
    void checkForUpdate()
      .then((result) => {
        if (!result) return;
        setRelease(result);
        setVisible(true);
      })
      .catch(() => {
        // Only show network errors for manual checks.
      });
  }, [automatic]);

  function close() {
    setVisible(false);
    setMessage("");
    setRelease(undefined);
  }

  async function check() {
    setVisible(true);
    setBusy(true);
    setMessage("");
    try {
      if (!release) {
        const latest = await checkForUpdate();
        if (latest) setRelease(latest);
        else setMessage(t("updateCurrent"));
      } else if (await installUpdate(release.url)) {
        close();
      } else {
        setMessage(t("updatePermission"));
      }
    } catch {
      setMessage(t(release ? "updateInstallFailed" : "updateCheckFailed"));
      setRelease(undefined);
    }
    setBusy(false);
  }

  if (!updatesEnabled) return null;
  const action = release ? t("updateInstall") : t("updateCheck");
  const progress = release ? t("updateDownloading") : t("updateChecking");
  return (
    <Fragment>
      {!automatic && (
        <Button variant="outline" onPress={check}>
          {t("updateCheck")}
        </Button>
      )}
      <Dialog
        visible={visible}
        onClose={() => {
          if (!busy) close();
        }}
      >
        <View style={{ gap: theme.spacing.md }}>
          <Typography variant="title">
            {release
              ? t("updateAvailable", { version: release.version })
              : t("updateTitle")}
          </Typography>
          {!!release?.notes && <Typography>{release.notes}</Typography>}
          {!!message && <Typography>{message}</Typography>}
          <Button disabled={busy} onPress={check}>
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
