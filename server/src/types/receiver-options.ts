import type { Config, RadioConfig } from "@/types/config";
import type { Page } from "@/types/page";

export interface ReceiverOptions extends RadioConfig {
  recoverUsb?: () => Promise<void>;
  clips: Config["clips"];
  onCall: (call: Page) => void;
}
