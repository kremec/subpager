import { type FC, Fragment } from "react";

import { AppRoot } from "@/components/app-root";
import { AppStatusBar } from "@/components/app-status-bar";
import { Toast } from "@/components/ui/toast";

const RootLayout: FC = () => {
  return (
    <Fragment>
      <AppStatusBar />
      <AppRoot />
      <Toast />
    </Fragment>
  );
};

export default RootLayout;
