import { type FC, Fragment, Suspense } from "react";

import { AppRoot } from "@/components/app-root";
import { AppStatusBar } from "@/components/app-status-bar";
import { UpdateDialog } from "@/components/update-dialog";

const RootLayout: FC = () => {
  return (
    <Fragment>
      <AppStatusBar />
      <AppRoot />
      <Suspense fallback={null}>
        <UpdateDialog />
      </Suspense>
    </Fragment>
  );
};

export default RootLayout;
