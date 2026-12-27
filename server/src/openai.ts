import { z } from "zod";
import { logInfo } from "@/log";
import { isObject } from "@/validation";

interface OpenAIRequest<T extends z.ZodObject> {
  key: string;
  instructions: string;
  data: object;
  name: string;
  schema: T;
  maxOutputTokens?: number;
}

const model = "gpt-6-luna";
export class OpenAIError extends Error {
  constructor(readonly status: number) {
    super(`OpenAI HTTP ${status}`);
  }
}

function readOpenAIResponse(payload: unknown): string {
  if (
    !isObject(payload) ||
    payload.status !== "completed" ||
    !Array.isArray(payload.output)
  )
    throw new Error("OpenAI response did not complete");
  const output = payload.output.filter(isObject);
  const finals = output.filter((item) => item.phase === "final_answer");
  const texts: string[] = [];
  for (const item of finals.length ? finals : output) {
    if (item.phase === "commentary" || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (!isObject(part)) throw new Error("Invalid OpenAI output");
      if (part.type === "refusal") throw new Error("OpenAI request refused");
      if (part.type === "output_text" && typeof part.text === "string")
        texts.push(part.text);
    }
  }
  if (texts.length !== 1) throw new Error("Expected one OpenAI result");
  return texts[0]!;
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
  if (!response.ok) {
    await response.body?.cancel();
    throw new OpenAIError(response.status);
  }
  const payload: unknown = await response.json();
  if (isObject(payload) && payload.usage)
    logInfo(
      `OpenAI ${name} usage; model=${model}; usage=${JSON.stringify(payload.usage)}`,
    );
  return schema.parse(JSON.parse(readOpenAIResponse(payload)));
}
