import { type FC, useEffect } from "react";

import { useNavigation } from "expo-router";
import { StackActions } from "expo-router/react-navigation";

import { OnboardingScreen } from "@/screens/onboarding/onboarding-screen";
import { useConnectionStore } from "@/stores/connection-store";

const OnboardingRoute: FC = () => {
  const navigation = useNavigation();

  useEffect(() => {
    return useConnectionStore.subscribe((state, previous) => {
      if (state.approved && !previous.approved && navigation.isFocused()) {
        // Queued navigation leaves a blank frame when the guard changes.
        navigation.dispatchSync(StackActions.replace("index"));
      }
    });
  }, [navigation]);

  return <OnboardingScreen />;
};

export default OnboardingRoute;
