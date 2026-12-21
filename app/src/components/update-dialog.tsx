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
        <View style={{ gap: theme.spacing.xs }}>
          <Typography variant="titleSmall">
            {t("updateAvailable", { version: update.version })}
          </Typography>
          {!!update.notes && (
            <Typography variant="bodySmall" color={theme.colors.textSecondary}>
              {update.notes}
            </Typography>
          )}
        </View>
        {status === UpdateStatus.PERMISSION && (
          <Typography variant="bodySmall">{t("updatePermission")}</Typography>
        )}
        {status === UpdateStatus.FAILED && (
          <Typography variant="bodySmall" color={theme.colors.danger}>
            {t("updateInstallFailed")}
          </Typography>
        )}
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            gap: theme.spacing.sm,
          }}
        >
          <Button
            variant="ghost"
            style={{ flexGrow: 1 }}
            disabled={busy}
            onPress={close}
          >
            {t("updateClose")}
          </Button>
          <Button
            variant="outline"
            style={{ flexGrow: 1 }}
            disabled={busy}
            onPress={install}
          >
            {busy ? t("updateDownloading") : t("updateInstall")}
          </Button>
        </View>
      </View>
    </Dialog>
  );
};
