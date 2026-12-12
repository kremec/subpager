import { type FC } from "react";

import { Redirect } from "expo-router";

import { Screen } from "@/components/ui/screen";
import { Typography } from "@/components/ui/typography";
import { spinPreviews } from "@/pager/spin-preview-data";
import { MessageRow } from "@/screens/history/components/message-row";
import { t } from "@/translation/use-translation";

const SpinPreviewRoute: FC = () => {
  if (!__DEV__) return <Redirect href="/" />;
  return (
    <Screen scroll edges={["left", "right", "bottom"]} style={{ padding: 0 }}>
      <Typography variant="bodySmall" style={{ paddingHorizontal: 16 }}>
        {t("spinPreviewHint")}
      </Typography>
      {spinPreviews.map(({ message, event }) => (
        <MessageRow key={message.id} message={message} spinEvent={event} />
      ))}
    </Screen>
  );
};
export default SpinPreviewRoute;
