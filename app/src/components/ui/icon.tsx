import { type ComponentType, type FC } from "react";

import type { IconProps } from "@tabler/icons-react-native";
import IconAlarm from "@tabler/icons-react-native/IconAlarm";
import IconArrowBadgeDown from "@tabler/icons-react-native/IconArrowBadgeDown";
import IconArrowBadgeUp from "@tabler/icons-react-native/IconArrowBadgeUp";
import IconArrowsMaximize from "@tabler/icons-react-native/IconArrowsMaximize";
import IconArrowUp from "@tabler/icons-react-native/IconArrowUp";
import IconBalloon from "@tabler/icons-react-native/IconBalloon";
import IconBarbell from "@tabler/icons-react-native/IconBarbell";
import IconBedOff from "@tabler/icons-react-native/IconBedOff";
import IconBike from "@tabler/icons-react-native/IconBike";
import IconBolt from "@tabler/icons-react-native/IconBolt";
import IconBrandFacebook from "@tabler/icons-react-native/IconBrandFacebook";
import IconBrandInstagram from "@tabler/icons-react-native/IconBrandInstagram";
import IconBrandReddit from "@tabler/icons-react-native/IconBrandReddit";
import IconBrandX from "@tabler/icons-react-native/IconBrandX";
import IconBrandYoutube from "@tabler/icons-react-native/IconBrandYoutube";
import IconBuildingBroadcastTower from "@tabler/icons-react-native/IconBuildingBroadcastTower";
import IconCactus from "@tabler/icons-react-native/IconCactus";
import IconCategory from "@tabler/icons-react-native/IconCategory";
import IconChartBubble from "@tabler/icons-react-native/IconChartBubble";
import IconChartRadar from "@tabler/icons-react-native/IconChartRadar";
import IconCheck from "@tabler/icons-react-native/IconCheck";
import IconChevronRight from "@tabler/icons-react-native/IconChevronRight";
import IconCircleX from "@tabler/icons-react-native/IconCircleX";
import IconDots from "@tabler/icons-react-native/IconDots";
import IconDownload from "@tabler/icons-react-native/IconDownload";
import IconDroplet from "@tabler/icons-react-native/IconDroplet";
import IconDropletHalfFilled from "@tabler/icons-react-native/IconDropletHalfFilled";
import IconDropletOff from "@tabler/icons-react-native/IconDropletOff";
import IconEdit from "@tabler/icons-react-native/IconEdit";
import IconExternalLink from "@tabler/icons-react-native/IconExternalLink";
import IconEye from "@tabler/icons-react-native/IconEye";
import IconEyeOff from "@tabler/icons-react-native/IconEyeOff";
import IconFileExport from "@tabler/icons-react-native/IconFileExport";
import IconFileImport from "@tabler/icons-react-native/IconFileImport";
import IconFlower from "@tabler/icons-react-native/IconFlower";
import IconFolder from "@tabler/icons-react-native/IconFolder";
import IconIceCream2 from "@tabler/icons-react-native/IconIceCream2";
import IconLogout from "@tabler/icons-react-native/IconLogout";
import IconMoodAngry from "@tabler/icons-react-native/IconMoodAngry";
import IconMoodAnnoyed from "@tabler/icons-react-native/IconMoodAnnoyed";
import IconMoodCry from "@tabler/icons-react-native/IconMoodCry";
import IconMoodHappy from "@tabler/icons-react-native/IconMoodHappy";
import IconMoodNeutral from "@tabler/icons-react-native/IconMoodNeutral";
import IconMoodSad from "@tabler/icons-react-native/IconMoodSad";
import IconMoodSadSquint from "@tabler/icons-react-native/IconMoodSadSquint";
import IconMoodSick from "@tabler/icons-react-native/IconMoodSick";
import IconPillFilled from "@tabler/icons-react-native/IconPillFilled";
import IconPlayerPause from "@tabler/icons-react-native/IconPlayerPause";
import IconPlayerPlay from "@tabler/icons-react-native/IconPlayerPlay";
import IconPlus from "@tabler/icons-react-native/IconPlus";
import IconPoo from "@tabler/icons-react-native/IconPoo";
import IconRepeat from "@tabler/icons-react-native/IconRepeat";
import IconRipple from "@tabler/icons-react-native/IconRipple";
import IconRun from "@tabler/icons-react-native/IconRun";
import IconSearch from "@tabler/icons-react-native/IconSearch";
import IconSnowflake from "@tabler/icons-react-native/IconSnowflake";
import IconToolsKitchen2 from "@tabler/icons-react-native/IconToolsKitchen2";
import IconTrash from "@tabler/icons-react-native/IconTrash";
import IconTrekking from "@tabler/icons-react-native/IconTrekking";
import IconUserHeart from "@tabler/icons-react-native/IconUserHeart";
import IconVolume from "@tabler/icons-react-native/IconVolume";
import IconVolumeOff from "@tabler/icons-react-native/IconVolumeOff";
import IconWorld from "@tabler/icons-react-native/IconWorld";
import IconX from "@tabler/icons-react-native/IconX";

export enum IconName {
  ALARM = "alarm",
  ARROW_BADGE_DOWN = "arrow-badge-down",
  ARROW_BADGE_UP = "arrow-badge-up",
  ARROW_UP = "arrow-up",
  BALLOON = "balloon",
  BARBELL = "barbell",
  BED_OFF = "bed-off",
  BIKE = "bike",
  BOLT = "bolt",
  BRAND_FACEBOOK = "brand-facebook",
  BRAND_INSTAGRAM = "brand-instagram",
  BRAND_REDDIT = "brand-reddit",
  BRAND_X = "brand-x",
  BRAND_YOUTUBE = "brand-youtube",
  BUILDING_BROADCAST_TOWER = "building-broadcast-tower",
  CACTUS = "cactus",
  CATEGORY = "category",
  CHART_BUBBLE = "chart-bubble",
  CHART_RADAR = "chart-radar",
  CHECK = "check",
  CHEVRON_RIGHT = "chevron-right",
  CIRCLE_X = "circle-x",
  DOTS = "dots",
  DOWNLOAD = "download",
  DROPLET = "droplet",
  DROPLET_HALF = "droplet-half",
  DROPLET_OFF = "droplet-off",
  EDIT = "edit",
  EXTERNAL_LINK = "external-link",
  EYE = "eye",
  EYE_OFF = "eye-off",
  FILE_EXPORT = "file-export",
  FILE_IMPORT = "file-import",
  FLOWER = "flower",
  FOLDER = "folder",
  FULLSCREEN = "fullscreen",
  ICE_CREAM_2 = "ice-cream-2",
  LOGOUT = "logout",
  MOOD_ANGRY = "mood-angry",
  MOOD_ANNOYED = "mood-annoyed",
  MOOD_CRY = "mood-cry",
  MOOD_HAPPY = "mood-happy",
  MOOD_NEUTRAL = "mood-neutral",
  MOOD_SAD = "mood-sad",
  MOOD_SAD_SQUINT = "mood-sad-squint",
  MOOD_SICK = "mood-sick",
  PILL = "pill",
  PLAYER_PAUSE = "player-pause",
  PLAYER_PLAY = "player-play",
  PLUS = "plus",
  POO = "poo",
  REPEAT = "repeat",
  RIPPLE = "ripple",
  RUN = "run",
  SEARCH = "search",
  SNOWFLAKE = "snowflake",
  TOOLS_KITCHEN_2 = "tools-kitchen-2",
  TRASH = "trash",
  TREKKING = "trekking",
  USER_HEART = "user-heart",
  VOLUME = "volume",
  VOLUME_OFF = "volume-off",
  WORLD = "world",
  X = "x",
}

const icons = {
  [IconName.ALARM]: IconAlarm,
  [IconName.ARROW_BADGE_DOWN]: IconArrowBadgeDown,
  [IconName.ARROW_BADGE_UP]: IconArrowBadgeUp,
  [IconName.ARROW_UP]: IconArrowUp,
  [IconName.BALLOON]: IconBalloon,
  [IconName.BARBELL]: IconBarbell,
  [IconName.BED_OFF]: IconBedOff,
  [IconName.BIKE]: IconBike,
  [IconName.BOLT]: IconBolt,
  [IconName.BRAND_FACEBOOK]: IconBrandFacebook,
  [IconName.BRAND_INSTAGRAM]: IconBrandInstagram,
  [IconName.BRAND_REDDIT]: IconBrandReddit,
  [IconName.BRAND_X]: IconBrandX,
  [IconName.BRAND_YOUTUBE]: IconBrandYoutube,
  [IconName.BUILDING_BROADCAST_TOWER]: IconBuildingBroadcastTower,
  [IconName.CACTUS]: IconCactus,
  [IconName.CATEGORY]: IconCategory,
  [IconName.CHART_BUBBLE]: IconChartBubble,
  [IconName.CHART_RADAR]: IconChartRadar,
  [IconName.CHECK]: IconCheck,
  [IconName.CHEVRON_RIGHT]: IconChevronRight,
  [IconName.CIRCLE_X]: IconCircleX,
  [IconName.DOTS]: IconDots,
  [IconName.DOWNLOAD]: IconDownload,
  [IconName.DROPLET]: IconDroplet,
  [IconName.DROPLET_HALF]: IconDropletHalfFilled,
  [IconName.DROPLET_OFF]: IconDropletOff,
  [IconName.EDIT]: IconEdit,
  [IconName.EXTERNAL_LINK]: IconExternalLink,
  [IconName.EYE]: IconEye,
  [IconName.EYE_OFF]: IconEyeOff,
  [IconName.FILE_EXPORT]: IconFileExport,
  [IconName.FILE_IMPORT]: IconFileImport,
  [IconName.FLOWER]: IconFlower,
  [IconName.FOLDER]: IconFolder,
  [IconName.FULLSCREEN]: IconArrowsMaximize,
  [IconName.ICE_CREAM_2]: IconIceCream2,
  [IconName.LOGOUT]: IconLogout,
  [IconName.MOOD_ANGRY]: IconMoodAngry,
  [IconName.MOOD_ANNOYED]: IconMoodAnnoyed,
  [IconName.MOOD_CRY]: IconMoodCry,
  [IconName.MOOD_HAPPY]: IconMoodHappy,
  [IconName.MOOD_NEUTRAL]: IconMoodNeutral,
  [IconName.MOOD_SAD]: IconMoodSad,
  [IconName.MOOD_SAD_SQUINT]: IconMoodSadSquint,
  [IconName.MOOD_SICK]: IconMoodSick,
  [IconName.PILL]: IconPillFilled,
  [IconName.PLAYER_PAUSE]: IconPlayerPause,
  [IconName.PLAYER_PLAY]: IconPlayerPlay,
  [IconName.PLUS]: IconPlus,
  [IconName.POO]: IconPoo,
  [IconName.REPEAT]: IconRepeat,
  [IconName.RIPPLE]: IconRipple,
  [IconName.RUN]: IconRun,
  [IconName.SEARCH]: IconSearch,
  [IconName.SNOWFLAKE]: IconSnowflake,
  [IconName.TOOLS_KITCHEN_2]: IconToolsKitchen2,
  [IconName.TRASH]: IconTrash,
  [IconName.TREKKING]: IconTrekking,
  [IconName.USER_HEART]: IconUserHeart,
  [IconName.VOLUME]: IconVolume,
  [IconName.VOLUME_OFF]: IconVolumeOff,
  [IconName.WORLD]: IconWorld,
  [IconName.X]: IconX,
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
