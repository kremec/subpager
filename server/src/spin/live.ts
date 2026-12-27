import { isObject } from "@/validation";
import { createErrorReporter, logInfo } from "@/log";
import type { SpinSync } from "@/spin/sync";

const report = createErrorReporter("SPIN live");
const decoder = new TextDecoder();
const separator = "\x1e";

function incidentIds(message: Record<string, unknown>) {
  const ids = new Set<string>();
  if (
    message.type !== 1 ||
    typeof message.target !== "string" ||
    message.target.toLowerCase() !== "action" ||
    !Array.isArray(message.arguments)
  )
    return ids;
  for (const arg of message.arguments) {
    if (!isObject(arg)) continue;
    const value = arg.lokacijaId;
    if (typeof value !== "string" && typeof value !== "number") continue;
    const id = String(value);
    if (/^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))) ids.add(id);
  }
  return ids;
}

export function watchSpin(groupId: number, sync: SpinSync) {
  let reconnect: ReturnType<typeof setTimeout>;
  let close: () => void;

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
    socket.binaryType = "arraybuffer";
    let buffer = "";
    // The reply we are waiting for; undefined once subscribed.
    let pending: "handshake" | "connection" | "subscription" | undefined =
      "handshake";
    let lastReceived = Date.now();
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const timeout = setTimeout(() => finish("Subscription timed out"), 10_000);
    let closed = false;

    function finish(reason?: string) {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      clearInterval(heartbeat);
      socket.close();
      if (reason) retry(reason);
    }
    close = finish;

    function send(message: object) {
      try {
        socket.send(JSON.stringify(message) + separator);
      } catch {
        finish("Send failed");
      }
    }

    function invoke(
      step: "connection" | "subscription",
      target: string,
      ...args: number[]
    ) {
      pending = step;
      timeout.refresh();
      send({ type: 1, invocationId: step, target, arguments: args });
    }

    function receive(message: Record<string, unknown>) {
      if (message.type === 7) return finish("Server closed the connection");
      if (!pending) {
        for (const id of incidentIds(message)) sync.notify(id);
        return;
      }
      if (pending === "handshake") {
        if (message.error || message.type !== undefined)
          return finish("Handshake rejected");
        heartbeat = setInterval(() => {
          if (Date.now() - lastReceived >= 45_000)
            return finish("Server stopped responding");
          send({ type: 6 });
        }, 15_000);
        return invoke("connection", "ConnectionId");
      }
      if (message.type !== 3 || message.invocationId !== pending) return;
      if (pending === "connection") {
        if (message.error || typeof message.result !== "string")
          return finish("Connection check rejected");
        return invoke("subscription", "AddToGroup", groupId);
      }
      if (message.error || message.result != null)
        return finish("Subscription rejected");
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
        if (buffer.length > 1_000_000) return finish("Oversized frame");
        const frames = buffer.split(separator);
        buffer = frames.pop()!;
        for (const frame of frames) {
          if (closed) return;
          if (!frame) continue;
          const message = JSON.parse(frame);
          if (!isObject(message)) return finish("Invalid frame");
          receive(message);
        }
      } catch {
        finish("Invalid frame");
      }
    };
    socket.onerror = () => finish("Connection failed");
    socket.onclose = () => finish("Connection closed");
  }
  connect();
  return () => {
    clearTimeout(reconnect);
    close?.();
  };
}
