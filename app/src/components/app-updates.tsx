import { type FC, Fragment, useEffect, useState } from "react";
import { View } from "react-native";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Typography } from "@/components/ui/typography";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";
import {
  checkForUpdate,
  installUpdate,
  type Release,
  savedInvite,
  updatesEnabled,
} from "@/updates";

interface AppUpdatesProps {
  automatic?: boolean;
}

export const AppUpdates: FC<AppUpdatesProps> = (props) => {
  const { automatic } = props;
  const theme = useTheme();
  const [visible, setVisible] = useState(false);
  const [code, setCode] = useState("");
  const [needsCode, setNeedsCode] = useState(false);
  const [release, setRelease] = useState<Release>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!automatic || !updatesEnabled) return;
    const invite = savedInvite();
    if (!invite) return;
    void checkForUpdate(invite)
      .then((result) => {
        if (typeof result === "string") return;
        setRelease(result);
        setVisible(true);
      })
      .catch(() => {
        // Only show network errors for manual checks.
      });
  }, [automatic]);

  function close() {
    setVisible(false);
    setCode("");
    setMessage("");
    setRelease(undefined);
  }

  async function check() {
    const invite = savedInvite() || code.trim();
    setVisible(true);
    setNeedsCode(!invite);
    if (!invite) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await checkForUpdate(invite);
      setCode("");
      setNeedsCode(result === "updateInvalidCode");
      if (typeof result === "string") setMessage(t(result));
      else setRelease(result);
    } catch {
      setNeedsCode(!savedInvite());
      setMessage(t("updateCheckFailed"));
    }
    setBusy(false);
  }

  async function install(url: string) {
    setMessage("");
    setBusy(true);
    try {
      if (await installUpdate(url)) close();
      else setMessage(t("updatePermission"));
    } catch {
      setMessage(t("updateInstallFailed"));
      setRelease(undefined);
    }
    setBusy(false);
  }

  if (!updatesEnabled) return null;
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
              ? t("updateAvailable", {
                  version: release.version,
                  build: release.build,
                })
              : t("updateTitle")}
          </Typography>
          {needsCode && (
            <Field
              label={t("updateCode")}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              value={code}
              onChangeText={setCode}
              editable={!busy}
            />
          )}
          {!!release?.notes && <Typography>{release.notes}</Typography>}
          {!!message && <Typography>{message}</Typography>}
          {release && (
            <Button disabled={busy} onPress={() => void install(release.url)}>
              {busy ? t("updateDownloading") : t("updateInstall")}
            </Button>
          )}
          {!release && (
            <Button
              disabled={busy || (needsCode && !code.trim())}
              onPress={check}
            >
              {busy ? t("updateChecking") : t("updateCheck")}
            </Button>
          )}
          <Button variant="ghost" disabled={busy} onPress={close}>
            {t("updateClose")}
          </Button>
        </View>
      </Dialog>
    </Fragment>
  );
};
