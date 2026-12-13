import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { isObject } from "../radio/decoder";
import { createErrorReporter, logInfo } from "../log";
import {
  defaultModel,
  isOpenAIPaused,
  OpenAIError,
  openAIRetry,
  readOpenAIResponse,
  requestOpenAI,
  type HttpRequest,
} from "../openai";

export interface LocationJob {
  active: boolean;
  state: "pending" | "ready" | "done" | "failed";
  nextAttempt: number;
  attempts: number;
  failures: number;
  leaseUntil: number;
  result?: string | null;
  address?: string | null;
  lastError?: string;
}

interface ClaimedLocation extends LocationJob {
  id: string;
  content: string;
}
interface LocationResult {
  location: string | null;
  address: string | null;
}

const instructions = Bun.file(
  new URL("./instructions.txt", import.meta.url),
).text();

export function parseLocationResult(
  text: string,
  content: string,
): LocationResult {
  return validateLocation(JSON.parse(text), content);
}

function validateLocation(value: unknown, content: string): LocationResult {
  if (
    !isObject(value) ||
    Object.keys(value).length !== 2 ||
    !("address" in value)
  )
    throw new Error("Expected a location and postal address");
  const { location, address } = value;
  if (
    location !== null &&
    (typeof location !== "string" ||
      !location ||
      location.trim() !== location ||
      !content.includes(location))
  )
    throw new Error("Location is not an exact source substring or null");
  if (address === null) return { location, address: null };
  if (
    !location ||
    typeof address !== "string" ||
    address.trim() !== address ||
    !/\p{L}.*(?:\s+|\/\s*)\d+(?:\s?\p{L}|\s*[-/]\s*(?:\d+\p{L}?|\p{L}))?(?=$|[\s,])/u.test(
      address,
    ) ||
    !location.includes(address)
  )
    throw new Error("Postal address is not a numbered source substring");
  for (
    let index = content.indexOf(location);
    index >= 0;
    index = content.indexOf(location, index + 1)
  ) {
    const start = index + location.indexOf(address);
    const before = content[start - 1] ?? "";
    const after = content.slice(start + address.length);
    if (
      !/[\p{L}\p{N}]/u.test(before) &&
      !/^[\p{L}\p{N}/]|^\s*[-/]\s*(?:\d+\p{L}?|\p{L})(?![\p{L}\p{N}])/u.test(
        after,
      ) &&
      !(/\d$/.test(address) && /^\s+\p{L}(?=$|[^\p{L}\p{N}])/u.test(after))
    )
      return { location, address };
  }
  throw new Error(
    "Postal address truncates a source word or house number suffix",
  );
}

export async function requestLocationOutput(
  content: string,
  key: string,
  model = defaultModel,
  request: HttpRequest = fetch,
  prompt?: string,
): Promise<string> {
  const payload = await requestOpenAI({
    key,
    model,
    request,
    input: [
      {
        role: "developer",
        content: [{ type: "input_text", text: prompt ?? (await instructions) }],
      },
      {
        role: "user",
        content: [
          { type: "input_text", text: JSON.stringify({ message: content }) },
        ],
      },
    ],
    name: "pager_location_source",
    properties: {
      location: { type: ["string", "null"] },
      address: { type: ["string", "null"] },
    },
  });
  return readOpenAIResponse(payload);
}

export class LocationExtraction {
  pausedUntil = 0;
  private pendingResult?: { job: ClaimedLocation; result: LocationResult };
  private report = createErrorReporter("Location extraction");

  constructor(
    private db: Firestore,
    private key = "",
    private model = defaultModel,
    private request: HttpRequest = fetch,
  ) {}

  canRun(job: { state: string }) {
    return job.state === "ready" || !!this.key;
  }

  private async claim(id: string): Promise<ClaimedLocation | null> {
    const ref = this.db.collection("locationJobs").doc(id);
    return this.db.runTransaction(async (tx) => {
      const job = (await tx.get(ref)).data() as LocationJob | undefined;
      const now = Date.now();
      if (
        !job?.active ||
        !this.canRun(job) ||
        job.nextAttempt > now ||
        job.leaseUntil > now ||
        (job.state === "pending" && this.pausedUntil > now)
      )
        return null;
      const message = await tx.get(this.db.collection("pagerEvents").doc(id));
      if (!message.exists || message.get("deleted") === true) {
        tx.delete(ref);
        return null;
      }
      if (job.state === "pending" && job.leaseUntil > 0) {
        tx.update(ref, {
          ...openAIRetry(job.failures),
          lastError: "Location worker did not finish before its lease expired",
        });
        return null;
      }
      const claimed = {
        ...job,
        id,
        content: message.get("content") as string,
        attempts: job.attempts + 1,
        leaseUntil: now + 60_000,
      };
      tx.update(ref, {
        attempts: claimed.attempts,
        leaseUntil: claimed.leaseUntil,
      });
      return claimed;
    });
  }

  private async fail(job: ClaimedLocation, error: string, status?: number) {
    this.report(error);
    const retry = openAIRetry(job.failures, status);
    if (isOpenAIPaused(error)) this.pausedUntil = retry.nextAttempt;
    const ref = this.db.collection("locationJobs").doc(job.id);
    await this.db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data() as LocationJob | undefined;
      if (!current?.active || current.attempts !== job.attempts) return;
      tx.update(ref, { ...retry, lastError: error });
    });
  }

  private async saveResult() {
    if (!this.pendingResult) return;
    const { job, result } = this.pendingResult;
    const ref = this.db.collection("locationJobs").doc(job.id);
    await this.db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data() as LocationJob | undefined;
      if (!current?.active || current.attempts !== job.attempts) return;
      tx.update(ref, {
        state: "ready",
        result: result.location,
        address: result.address,
        leaseUntil: 0,
        nextAttempt: Date.now(),
      });
    });
    this.pendingResult = undefined;
  }

  private async publish(job: ClaimedLocation) {
    const jobRef = this.db.collection("locationJobs").doc(job.id);
    await this.db.runTransaction(async (tx) => {
      const current = (await tx.get(jobRef)).data() as LocationJob | undefined;
      if (
        !current?.active ||
        current.state !== "ready" ||
        current.attempts !== job.attempts
      )
        return;
      const messageRef = this.db.collection("pagerEvents").doc(job.id);
      const message = await tx.get(messageRef);
      if (!message.exists)
        throw new Error("Location destination message is missing");
      if (message.get("deleted") === true) {
        tx.delete(jobRef);
        return;
      }
      const spinRef = this.db.collection("spinJobs").doc(job.id);
      const spin = await tx.get(spinRef);
      const { location, address } = validateLocation(
        { location: current.result, address: current.address ?? null },
        message.get("content"),
      );
      tx.update(messageRef, {
        location,
        locationAddress: address,
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (
        spin.get("active") &&
        spin.get("state") !== "ready" &&
        (current.result || spin.get("state") === "pending")
      )
        tx.update(spinRef, {
          state: "pending",
          checkedRevision: FieldValue.delete(),
          checkedReports: FieldValue.delete(),
          attempts: (spin.get("attempts") ?? 0) + 1,
          leaseUntil: 0,
          nextAttempt: Date.now(),
        });
      tx.delete(jobRef);
    });
  }

  private async extract(job: ClaimedLocation) {
    let result: LocationResult;
    const startedAt = performance.now();
    try {
      const output = await requestLocationOutput(
        job.content,
        this.key,
        this.model,
        this.request,
      );
      logInfo(
        `OpenAI location result for call ${job.id}; model=${this.model}; durationMs=${Math.round(performance.now() - startedAt)}; result=${output}`,
      );
      result = parseLocationResult(output, job.content);
    } catch (error) {
      await this.fail(
        job,
        error instanceof Error ? error.message : "Location extraction failed",
        error instanceof OpenAIError ? error.status : undefined,
      );
      return;
    }
    // A failed Firestore write retries this cached paid result, never inference.
    this.pendingResult = { job, result };
    await this.saveResult();
    this.report(null);
  }

  async run(ids: string[]) {
    await this.saveResult();
    // Ready results are published even while new inference is paused for quota.
    for (const id of ids) {
      const job = await this.claim(id);
      if (!job) continue;
      if (job.state === "ready") await this.publish(job);
      else await this.extract(job);
      // Yield between jobs so shutdown never drains a backlog of paid requests.
      break;
    }
  }
}
