import type { Config, RadioConfig } from "@/types/config";
import type { Page } from "@/types/pager/page";

export interface ReceiverOptions {
  radio: RadioConfig;
  recoverUsb?: () => Promise<void>;
  clips: Config["clips"];
  onCall: (call: Page) => void;
}
