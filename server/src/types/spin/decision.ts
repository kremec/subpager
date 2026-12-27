import { z } from "zod";
import type { SpinReport } from "@/types/spin/catalog";

export enum SpinLinkStatus {
  ABSENT = "absent",
  VALID = "valid",
  INVALID = "invalid",
  UNCERTAIN = "uncertain",
}

export function spinDecisionSchema(
  candidates: SpinReport[],
  addressCount: number,
  currentLinkId?: string,
) {
  return z.object({
    incidentId: z.enum(candidates.map((event) => event.id)).nullable(),
    addressIndex: addressCount
      ? z
          .int()
          .min(0)
          .max(addressCount - 1)
          .nullable()
      : z.null(),
    currentLinkStatus: currentLinkId
      ? z.enum([
          SpinLinkStatus.VALID,
          SpinLinkStatus.INVALID,
          SpinLinkStatus.UNCERTAIN,
        ])
      : z.enum([SpinLinkStatus.ABSENT]),
  });
}
