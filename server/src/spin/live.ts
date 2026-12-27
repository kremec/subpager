import { createErrorReporter, logInfo } from "@/log";
import type { SpinSync } from "@/spin/sync";
import { HubMessage, HubPhase, type HubFrame } from "@/types/spin/hub-frame";
import { isObject } from "@/validation";

const report = createErrorReporter("SPIN live");
const decoder = new TextDecoder();
const separator = "\x1e";

function incidentIds(message: HubFrame) {
  const ids = new Set<string>();
  if (
    message.type !== HubMessage.INVOCATION ||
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
  let phase = HubPhase.HANDSHAKE;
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

  function ping() {
    if (Date.now() - lastReceived >= 45_000)
      return fail("Server stopped responding");
    send({ type: HubMessage.PING });
  }

  // The phase doubles as the invocation ID, so unrelated replies are ignored.
  function invoke(
    next: HubPhase.CONNECTION | HubPhase.SUBSCRIPTION,
    target: string,
    args: number[],
  ) {
    phase = next;
    timeout.refresh();
    send({
      type: HubMessage.INVOCATION,
      invocationId: phase,
      target,
      arguments: args,
    });
  }

  function receive(message: HubFrame) {
    if (message.type === HubMessage.CLOSE)
      return fail("Server closed the connection");

    if (phase === HubPhase.READY) {
      for (const id of incidentIds(message)) sync.notify(id);
      return;
    }

    if (phase === HubPhase.HANDSHAKE) {
      if (message.error || message.type !== undefined)
        return fail("Handshake rejected");
      heartbeat = setInterval(ping, 15_000);
      return invoke(HubPhase.CONNECTION, "ConnectionId", []);
    }

    if (
      message.type !== HubMessage.COMPLETION ||
      message.invocationId !== phase
    )
      return;
    if (phase === HubPhase.CONNECTION) {
      if (message.error || typeof message.result !== "string")
        return fail("Connection check rejected");
      return invoke(HubPhase.SUBSCRIPTION, "AddToGroup", [groupId]);
    }

    if (message.error || message.result != null)
      return fail("Subscription rejected");
    clearTimeout(timeout);
    phase = HubPhase.READY;
    report(null);
    logInfo(`SPIN live subscribed to public group ${groupId}`);
    // Catch up on reports that arrived while the socket was disconnected.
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
