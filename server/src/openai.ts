import { z } from "zod";
import { logInfo } from "@/log";

const model = "gpt-6-luna";
export class OpenAIError extends Error {
  constructor(readonly status: number) {
    super(`OpenAI HTTP ${status}`);
  }
}

interface OpenAIRequest<T extends z.ZodObject> {
  key: string;
  instructions: string;
  data: object;
  name: string;
  schema: T;
  maxOutputTokens?: number;
}

interface OpenAIResponse {
  usage?: object;
  output: {
    phase?: string;
    content?: { type: string; text?: string }[];
  }[];
}

export async function requestOpenAI<T extends z.ZodObject>(
  options: OpenAIRequest<T>,
): Promise<z.output<T>> {
  const { key, instructions, data, name, schema, maxOutputTokens } = options;
  const { $schema: _, ...jsonSchema } = z.toJSONSchema(schema);
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      // No breakpoints: skip cache writes for one-shot prompts with little reuse.
      prompt_cache_options: { mode: "explicit" },
      input: [
        { role: "developer", content: instructions },
        { role: "user", content: JSON.stringify(data) },
      ],
      text: {
        format: {
          type: "json_schema",
          name,
          strict: true,
          schema: jsonSchema,
        },
      },
      max_output_tokens: maxOutputTokens,
      reasoning: { effort: "none" },
      store: false,
    }),
    signal: AbortSignal.timeout(40_000),
  });
  if (!response.ok) throw new OpenAIError(response.status);
  const { usage, output }: OpenAIResponse = await response.json();
  logInfo(
    `OpenAI ${name} usage; model=${model}; usage=${JSON.stringify(usage)}`,
  );
  const result = output
    .filter(({ phase }) => phase !== "commentary")
    .flatMap(({ content = [] }) => content)
    .findLast(({ type }) => type === "output_text");
  if (!result?.text) throw new Error("OpenAI returned no result");
  // A truncated or refused response fails to parse.
  return schema.parse(JSON.parse(result.text));
}
