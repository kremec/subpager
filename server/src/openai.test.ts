import { expect, test } from "bun:test";
import { readOpenAIResponse } from "./openai";

test("Responses output uses only the final answer when commentary is also present", () => {
  const final = '{"location":"Pavsiceva ulica 18"}';
  expect(
    readOpenAIResponse({
      status: "completed",
      output: [
        {
          type: "message",
          phase: "commentary",
          content: [{ type: "output_text", text: "Checking the address." }],
        },
        {
          type: "message",
          phase: "final_answer",
          content: [{ type: "output_text", text: final }],
        },
      ],
    }),
  ).toBe(final);
});

test("a completed response with only commentary is not a usable result", () => {
  expect(() =>
    readOpenAIResponse({
      status: "completed",
      output: [
        {
          type: "message",
          phase: "commentary",
          content: [{ type: "output_text", text: '{"location":null}' }],
        },
      ],
    }),
  ).toThrow("Expected one OpenAI result");
});

test("an incomplete response is rejected even when it contains valid final JSON", () => {
  expect(() =>
    readOpenAIResponse({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [
        {
          type: "message",
          phase: "final_answer",
          content: [{ type: "output_text", text: '{"location":null}' }],
        },
      ],
    }),
  ).toThrow("OpenAI response did not complete");
});

test("refusals never become usable model results", () => {
  expect(() =>
    readOpenAIResponse({
      status: "completed",
      output: [{ content: [{ type: "refusal" }] }],
    }),
  ).toThrow("refused");
});
