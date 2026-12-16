import type { PagerReception } from "@shared/events";
import type { PageBody } from "@/types/page";

export interface PagerEvent extends PageBody {
  receptions: PagerReception[];
}
