import { logInfo } from "./log";
import { isObject } from "./radio/decoder";

const model = "gpt-6-luna";
const pauseStatuses = [401, 403, 429];

export function isOpenAIPaused(lastError?: string) {
  return pauseStatuses.some((status) => lastError === `OpenAI HTTP ${status}`);
}

export class OpenAIError extends Error {
  constructor(readonly status: number) {
    super(`OpenAI HTTP ${status}`);
  }
}

export function openAIRetry(failures: number, status?: number) {
  const blocked = status !== undefined && pauseStatuses.includes(status);
  const count = failures + (blocked ? 0 : 1);
  const active = status !== 400 && (blocked || count < 5);
  return {
    failures: count,
    active,
    leaseUntil: 0,
    nextAttempt:
      Date.now() +
      (blocked
        ? 3_600_000
        : Math.min(300_000, 15_000 * 2 ** Math.min(count - 1, 5))),
  };
}

function readOpenAIResponse(payload: unknown): string {
  if (
    !isObject(payload) ||
    payload.status !== "completed" ||
    !Array.isArray(payload.output)
  )
    throw new Error("OpenAI response did not complete");
  const texts: string[] = [];
  const finals = payload.output.filter(
    (item) => isObject(item) && item.phase === "final_answer",
  );
  const output = finals.length
    ? finals
    : payload.output.filter(
        (item) => !isObject(item) || item.phase !== "commentary",
      );
  for (const item of output) {
    if (!isObject(item) || !Array.isArray(item.content)) continue;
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

interface OpenAIRequest {
  key: string;
  instructions: string;
  data: object;
  name: string;
  properties: Record<string, object>;
  maxOutputTokens?: number;
}

export async function requestOpenAI(options: OpenAIRequest): Promise<unknown> {
  const { key, instructions, data, name, properties, maxOutputTokens } =
    options;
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
          schema: {
            type: "object",
            properties,
            required: Object.keys(properties),
            additionalProperties: false,
          },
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
  return JSON.parse(readOpenAIResponse(payload));
}
