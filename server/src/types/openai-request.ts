import type { z } from "zod";

export interface OpenAIRequest<T extends z.ZodObject> {
  key: string;
  instructions: string;
  data: object;
  name: string;
  schema: T;
  maxOutputTokens?: number;
}
