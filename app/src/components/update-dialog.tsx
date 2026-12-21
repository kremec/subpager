import { type FC, use, useState } from "react";
import { View } from "react-native";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Typography } from "@/components/ui/typography";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";
import { availableUpdate, installUpdate } from "@/updates";

enum UpdateStatus {
  INSTALLING = "installing",
  PERMISSION = "permission",
  FAILED = "failed",
  DISMISSED = "dismissed",
}

export const UpdateDialog: FC = () => {
  const theme = useTheme();
  const update = use(availableUpdate);
  const [status, setStatus] = useState<UpdateStatus>();

  if (!update || status === UpdateStatus.DISMISSED) return null;

  const busy = status === UpdateStatus.INSTALLING;
  const close = () => setStatus(UpdateStatus.DISMISSED);
  const install = () => {
    setStatus(UpdateStatus.INSTALLING);
    void installUpdate(update.url).then(
      (started) => {
        if (started) return close();
        setStatus(UpdateStatus.PERMISSION);
      },
      () => setStatus(UpdateStatus.FAILED),
    );
  };

  return (
    <Dialog visible onClose={() => !busy && close()}>
      <View style={{ gap: theme.spacing.md }}>
        <Typography variant="title">
          {t("updateAvailable", { version: update.version })}
        </Typography>
        {!!update.notes && <Typography>{update.notes}</Typography>}
        {status === UpdateStatus.PERMISSION && (
          <Typography>{t("updatePermission")}</Typography>
        )}
        {status === UpdateStatus.FAILED && (
          <Typography>{t("updateInstallFailed")}</Typography>
        )}
        <Button disabled={busy} onPress={install}>
          {busy ? t("updateDownloading") : t("updateInstall")}
        </Button>
        <Button variant="ghost" disabled={busy} onPress={close}>
          {t("updateClose")}
        </Button>
      </View>
    </Dialog>
  );
};
