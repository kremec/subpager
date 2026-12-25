import { type FC, type PropsWithChildren } from "react";
import { type StyleProp, View, type ViewStyle } from "react-native";

import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { useTheme } from "@/theme/use-theme";

interface ScreenProps {
  style?: StyleProp<ViewStyle>;
}

export const Screen: FC<PropsWithChildren<ScreenProps>> = (props) => {
  const { children, style } = props;
  const theme = useTheme();

  return (
    <SafeAreaProvider>
      <SafeAreaView
        style={{ flex: 1, backgroundColor: theme.colors.background }}
      >
        <View
          style={[
            {
              flex: 1,
              width: "100%",
              maxWidth: 820,
              alignSelf: "center",
              paddingHorizontal: theme.spacing.lg,
              paddingTop: theme.spacing.md,
              gap: theme.spacing.lg,
            },
            style,
          ]}
        >
          {children}
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
};
