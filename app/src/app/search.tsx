import { type FC } from "react";

import { Redirect, useLocalSearchParams } from "expo-router";

import { SearchScreen } from "@/screens/search/search-screen";
import { useConnectionStore } from "@/stores/connection-store";

const SearchRoute: FC = () => {
  const approved = useConnectionStore((state) => state.approved);
  const { spinPreview } = useLocalSearchParams<{ spinPreview?: string }>();
  if (!approved) return <Redirect href="/" />;

  return <SearchScreen spinPreview={__DEV__ && spinPreview === "1"} />;
};

export default SearchRoute;
