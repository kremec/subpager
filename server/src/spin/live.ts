import type { HubFrame, HubStep } from "@/types/spin/hub-frame";
import { isObject } from "@/validation";
import { createErrorReporter, logInfo } from "@/log";
import type { SpinSync } from "@/spin/sync";

const report = createErrorReporter("SPIN live");
const decoder = new TextDecoder();
const separator = "\x1e";

function incidentIds(message: HubFrame) {
  const ids = new Set<string>();
  if (
    message.type !== 1 ||
    typeof message.target !== "string" ||
    message.target.toLowerCase() !== "action" ||
    !Array.isArray(message.arguments)
  )
    return ids;
  for (const arg of message.arguments) {
    const value = arg?.lokacijaId;
    if (typeof value !== "string" && typeof value !== "number") continue;
    const id = String(value);
    if (/^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))) ids.add(id);
  }
  return ids;
}

export function watchSpin(groupId: number, sync: SpinSync) {
  let reconnect: ReturnType<typeof setTimeout>;
  let close: (() => void) | undefined;

  function retry(reason: string) {
    report(`${reason}; reconnecting in 15 seconds`);
    reconnect = setTimeout(connect, 15_000);
  }

  function connect() {
    let socket: WebSocket;
    try {
      socket = new WebSocket("wss://spin3.sos112.si/api/hub/lokacija");
    } catch {
      return retry("Connection failed");
    }
    close = subscribe(socket, groupId, sync, retry);
  }
  connect();
  return () => {
    clearTimeout(reconnect);
    close?.();
  };
}

function subscribe(
  socket: WebSocket,
  groupId: number,
  sync: SpinSync,
  retry: (reason: string) => void,
) {
  socket.binaryType = "arraybuffer";
  let buffer = "";
  // The reply we are waiting for; undefined once subscribed.
  let pending: HubStep | undefined = "handshake";
  let lastReceived = Date.now();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const timeout = setTimeout(() => fail("Subscription timed out"), 10_000);
  let closed = false;

  function close() {
    closed = true;
    clearTimeout(timeout);
    clearInterval(heartbeat);
    socket.close();
  }

  function fail(reason: string) {
    if (closed) return;
    close();
    retry(reason);
  }

  function send(message: object) {
    try {
      socket.send(JSON.stringify(message) + separator);
    } catch {
      fail("Send failed");
    }
  }

  function invoke(step: HubStep, target: string, ...args: number[]) {
    pending = step;
    timeout.refresh();
    send({ type: 1, invocationId: step, target, arguments: args });
  }

  function receive(message: HubFrame) {
    if (message.type === 7) return fail("Server closed the connection");
    if (!pending) {
      for (const id of incidentIds(message)) sync.notify(id);
      return;
    }
    if (pending === "handshake") {
      if (message.error || message.type !== undefined)
        return fail("Handshake rejected");
      heartbeat = setInterval(() => {
        if (Date.now() - lastReceived >= 45_000)
          return fail("Server stopped responding");
        send({ type: 6 });
      }, 15_000);
      return invoke("connection", "ConnectionId");
    }
    if (message.type !== 3 || message.invocationId !== pending) return;
    if (pending === "connection") {
      if (message.error || typeof message.result !== "string")
        return fail("Connection check rejected");
      return invoke("subscription", "AddToGroup", groupId);
    }
    if (message.error || message.result != null)
      return fail("Subscription rejected");
    clearTimeout(timeout);
    pending = undefined;
    report(null);
    logInfo(`SPIN live subscribed to public group ${groupId}`);
    sync.recover();
  }

  socket.onopen = () => {
    if (!closed) send({ protocol: "json", version: 1 });
  };
  socket.onmessage = ({ data }) => {
    if (closed) return;
    lastReceived = Date.now();
    try {
      buffer += typeof data === "string" ? data : decoder.decode(data);
      if (buffer.length > 1_000_000) return fail("Oversized frame");
      const frames = buffer.split(separator);
      buffer = frames.pop()!;
      for (const frame of frames) {
        if (closed) return;
        if (!frame) continue;
        const message = JSON.parse(frame);
        if (!isObject(message)) return fail("Invalid frame");
        receive(message);
      }
    } catch {
      fail("Invalid frame");
    }
  };
  socket.onerror = () => fail("Connection failed");
  socket.onclose = () => fail("Connection closed");
  return close;
}
