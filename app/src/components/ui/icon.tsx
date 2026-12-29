import { type ComponentType, type FC } from "react";

import type { IconProps } from "@tabler/icons-react-native";
import IconArrowUp from "@tabler/icons-react-native/IconArrowUp";
import IconBuildingBroadcastTower from "@tabler/icons-react-native/IconBuildingBroadcastTower";
import IconCategory from "@tabler/icons-react-native/IconCategory";
import IconCircleX from "@tabler/icons-react-native/IconCircleX";
import IconDots from "@tabler/icons-react-native/IconDots";
import IconSearch from "@tabler/icons-react-native/IconSearch";

export enum IconName {
  ARROW_UP = "arrow-up",
  BUILDING_BROADCAST_TOWER = "building-broadcast-tower",
  CATEGORY = "category",
  CIRCLE_X = "circle-x",
  DOTS = "dots",
  SEARCH = "search",
}

const icons = {
  [IconName.ARROW_UP]: IconArrowUp,
  [IconName.BUILDING_BROADCAST_TOWER]: IconBuildingBroadcastTower,
  [IconName.CATEGORY]: IconCategory,
  [IconName.CIRCLE_X]: IconCircleX,
  [IconName.DOTS]: IconDots,
  [IconName.SEARCH]: IconSearch,
} satisfies Record<IconName, ComponentType<IconProps>>;

interface AppIconProps extends IconProps {
  name: IconName;
  filled?: boolean;
}

export const Icon: FC<AppIconProps> = (props) => {
  const { name, filled = false, strokeWidth, ...iconProps } = props;
  const Component = icons[name];

  return (
    <Component
      {...iconProps}
      fill={filled ? iconProps.color : "transparent"}
      strokeWidth={filled ? 0 : (strokeWidth ?? 1.8)}
    />
  );
};
