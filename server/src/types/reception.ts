import { z } from "zod";
import { page } from "@/types/page";

export const receptionSchema = page.extend({
  sourceId: z
    .string()
    .regex(
      /^(?:[A-Za-z0-9]{20}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i,
    ),
});

export type Reception = z.infer<typeof receptionSchema>;
