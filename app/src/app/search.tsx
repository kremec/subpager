import { type FC } from "react";

import { Redirect } from "expo-router";

import { SearchScreen } from "@/screens/search/search-screen";
import { useConnectionStore } from "@/stores/connection-store";

const SearchRoute: FC = () => {
  const approved = useConnectionStore((state) => state.approved);

  if (!approved) {
    return <Redirect href="/" />;
  }

  return <SearchScreen />;
};

export default SearchRoute;
