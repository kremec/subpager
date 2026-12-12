import { type FC } from "react";
import { View } from "react-native";

import { LegendList } from "@legendapp/list/react-native";

import { Icon, IconName } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Typography } from "@/components/ui/typography";
import { MessageRow } from "@/screens/history/components/message-row";
import {
  type MessageListOptions,
  useMessageList,
} from "@/screens/history/use-message-list";
import { useTheme } from "@/theme/use-theme";
import { t } from "@/translation/use-translation";

interface MessageListProps extends MessageListOptions {
  loading?: boolean;
}

export const MessageList: FC<MessageListProps> = (props) => {
  const { loading = false, query } = props;
  const theme = useTheme();
  const { listProps, spinEvents, showBackToTop, scrollToTop } =
    useMessageList(props);
  let emptyMessage = loading ? t("feedLoading") : t("feedNoMessages");
  if (query?.trim()) emptyMessage = t("feedNoMatches");

  return (
    <View style={{ flex: 1 }}>
      <LegendList
        {...listProps}
        renderItem={({ item }) => (
          <MessageRow
            message={item}
            spinEvent={
              item.spinEventId ? spinEvents.get(item.spinEventId) : undefined
            }
          />
        )}
        recycleItems
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator
        indicatorStyle={theme.themeName === "dark" ? "white" : "black"}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: theme.spacing.xl }}
        ListEmptyComponent={
          <View
            style={{
              flex: 1,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: theme.spacing.xl,
              paddingBottom: 80,
            }}
          >
            <Typography variant="titleSmall" style={{ textAlign: "center" }}>
              {emptyMessage}
            </Typography>
          </View>
        }
      />
      {showBackToTop && (
        <IconButton
          onPress={scrollToTop}
          style={{
            position: "absolute",
            top: theme.spacing.sm,
            alignSelf: "center",
            width: "auto",
            paddingHorizontal: theme.spacing.md,
            flexDirection: "row",
            gap: theme.spacing.xs,
          }}
        >
          <Icon name={IconName.ARROW_UP} size={18} color={theme.colors.text} />
          <Typography>{t("feedBackToTop")}</Typography>
        </IconButton>
      )}
    </View>
  );
};
