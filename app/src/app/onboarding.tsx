import { type FC } from "react";

import { useNavigation } from "expo-router";
import { StackActions } from "expo-router/react-navigation";

import { OnboardingScreen } from "@/screens/onboarding/onboarding-screen";

const OnboardingRoute: FC = () => {
  const navigation = useNavigation();

  const handleContinue = () => {
    // Queued navigation leaves a blank frame when the guard changes.
    if (navigation.isFocused())
      navigation.dispatchSync(StackActions.replace("index"));
  };

  return <OnboardingScreen onContinue={handleContinue} />;
};

export default OnboardingRoute;
