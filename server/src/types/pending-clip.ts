import type { CaptureWindow } from "@/radio/clip";
import type { Page } from "@/types/page";

export interface PendingClip {
  capture: CaptureWindow;
  calls: Page[];
  startedAt: string;
}
