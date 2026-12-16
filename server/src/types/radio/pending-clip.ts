import type { CaptureWindow } from "@/radio/clip";
import type { Page } from "@/types/pager/page";

export interface PendingClip {
  capture: CaptureWindow;
  calls: Page[];
  startedAt: string;
}
