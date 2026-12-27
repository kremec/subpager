import { z } from "zod";

export function spinDecisionSchema(
  ids: string[],
  addressCount: number,
  currentLinkId?: string,
) {
  return z.object({
    incidentId: z.enum(ids).nullable(),
    addressIndex: addressCount
      ? z
          .int()
          .min(0)
          .max(addressCount - 1)
          .nullable()
      : z.null(),
    currentLinkStatus: currentLinkId
      ? z.enum(["valid", "invalid", "uncertain"])
      : z.enum(["absent"]),
  });
}
