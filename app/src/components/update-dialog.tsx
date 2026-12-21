import { type FC, useEffect, useState } from "react";
import { View } from "react-native";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Typography } from "@/components/ui/typography";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";
import { checkForUpdate, type Release } from "@/updates";

export const UpdateDialog: FC = () => {
  const theme = useTheme();
  const [release, setRelease] = useState<Release>();
  const [status, setStatus] = useState<
    "installing" | "updatePermission" | "updateInstallFailed"
  >();

  useEffect(() => {
    void checkForUpdate()
      .then(setRelease)
      .catch(() => {});
  }, []);

  if (!release) return null;

  const busy = status === "installing";
  const close = () => setRelease(undefined);
  const install = async () => {
    if (busy) return;
    setStatus("installing");
    try {
      if (await release.install()) close();
      else setStatus("updatePermission");
    } catch {
      setStatus("updateInstallFailed");
    }
  };

  return (
    <Dialog visible onClose={() => !busy && close()}>
      <View style={{ gap: theme.spacing.md }}>
        <Typography variant="title">
          {t("updateAvailable", { version: release.version })}
        </Typography>
        {status && !busy && <Typography>{t(status)}</Typography>}
        <Button disabled={busy} onPress={install}>
          {t(busy ? "updateDownloading" : "updateInstall")}
        </Button>
        <Button variant="ghost" disabled={busy} onPress={close}>
          {t("updateClose")}
        </Button>
      </View>
    </Dialog>
  );
};
