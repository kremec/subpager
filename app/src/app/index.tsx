import { type FC } from "react";

import { HistoryScreen } from "@/screens/history/history-screen";
import { OnboardingScreen } from "@/screens/onboarding/onboarding-screen";
import { useConnectionStore } from "@/stores/connection-store";

const HistoryRoute: FC = () => {
  const approved = useConnectionStore((state) => state.approved);

  if (!approved) {
    return <OnboardingScreen />;
  }

  return <HistoryScreen />;
};

export default HistoryRoute;
