import { type FC, Fragment } from "react";

import { AppRoot } from "@/components/app-root";
import { AppStatusBar } from "@/components/app-status-bar";
import { UpdateDialog } from "@/components/update-dialog";

const RootLayout: FC = () => {
  return (
    <Fragment>
      <AppStatusBar />
      <AppRoot />
      <UpdateDialog />
    </Fragment>
  );
};

export default RootLayout;
