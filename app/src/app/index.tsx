import { type FC } from "react";

import { HistoryScreen } from "@/screens/history/history-screen";
import { OnboardingScreen } from "@/screens/onboarding/onboarding-screen";
import { useConnectionStore } from "@/stores/connection-store";

const FeedRoute: FC = () => {
  const onboarded = useConnectionStore((state) => state.approved);

  if (!onboarded) {
    return <OnboardingScreen />;
  }

  return <HistoryScreen />;
};

export default FeedRoute;
