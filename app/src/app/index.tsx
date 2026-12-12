import { type FC } from "react";

import { useLocalSearchParams } from "expo-router";

import { HistoryScreen } from "@/screens/history/history-screen";
import { OnboardingScreen } from "@/screens/onboarding/onboarding-screen";
import { useConnectionStore } from "@/stores/connection-store";

const HistoryRoute: FC = () => {
  const approved = useConnectionStore((state) => state.approved);
  const { spinPreview } = useLocalSearchParams<{ spinPreview?: string }>();
  if (!approved) return <OnboardingScreen />;

  return <HistoryScreen spinPreview={__DEV__ && spinPreview === "1"} />;
};
export default HistoryRoute;
