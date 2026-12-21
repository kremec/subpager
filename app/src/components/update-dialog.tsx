import { type FC, useState } from "react";
import { View } from "react-native";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Typography } from "@/components/ui/typography";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";
import type { Release } from "@/updates";

interface UpdateDialogProps {
  release: Release;
  onClose: () => void;
}

export const UpdateDialog: FC<UpdateDialogProps> = (props) => {
  const { release, onClose } = props;
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function install() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      if (await release.install()) onClose();
      else setMessage(t("updatePermission"));
    } catch {
      setMessage(t("updateInstallFailed"));
    }
    setBusy(false);
  }

  return (
    <Dialog visible onClose={() => !busy && onClose()}>
      <View style={{ gap: theme.spacing.md }}>
        <Typography variant="title">
          {t("updateAvailable", { version: release.version })}
        </Typography>
        {!!message && <Typography>{message}</Typography>}
        <Button disabled={busy} onPress={install}>
          {t(busy ? "updateDownloading" : "updateInstall")}
        </Button>
        <Button variant="ghost" disabled={busy} onPress={onClose}>
          {t("updateClose")}
        </Button>
      </View>
    </Dialog>
  );
};
