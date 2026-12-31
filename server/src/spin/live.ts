import { createErrorReporter, errorMessage, logInfo } from "@/log";

// SignalR JSON protocol message types.
const INVOCATION = 1;
const COMPLETION = 3;
const PING = 6;

const separator = "\x1e";

interface HubMessage {
  type?: number;
  invocationId?: string;
  error?: string;
  arguments?: { lokacijaId?: number }[];
}

export function watchSpin(
  groups: number[],
  sync: { notify(id: string): void; recover(): void },
) {
  const report = createErrorReporter("SPIN live");
  let socket: WebSocket;
  let ping: ReturnType<typeof setInterval> | undefined;
  let watchdog: ReturnType<typeof setTimeout>;
  let reconnect: ReturnType<typeof setTimeout>;
  const pending = new Set<string>();

  function send(message: object) {
    socket.send(JSON.stringify(message) + separator);
  }

  function receive(message: HubMessage) {
    if (message.error) throw new Error(message.error);
    if (
      message.type === COMPLETION &&
      message.invocationId &&
      pending.delete(message.invocationId) &&
      !pending.size
    ) {
      report(null);
      logInfo(`SPIN live subscribed to public groups ${groups.join(", ")}`);
      // Catch up on reports that arrived while disconnected.
      sync.recover();
    }
    if (message.type !== INVOCATION) return;
    for (const { lokacijaId } of message.arguments ?? [])
      if (lokacijaId) sync.notify(String(lokacijaId));
  }

  function close() {
    socket.onclose = null;
    socket.onmessage = null;
    socket.close();
    clearInterval(ping);
    clearTimeout(watchdog);
  }

  function disconnect(reason: string) {
    close();
    report(`${reason}; reconnecting in 15 seconds`);
    reconnect = setTimeout(connect, 15_000);
  }

  function connect() {
    pending.clear();
    for (const id of groups) pending.add(String(id));
    socket = new WebSocket("wss://spin3.sos112.si/api/hub/lokacija");
    watchdog = setTimeout(disconnect, 45_000, "Server stopped responding");
    socket.onclose = () => disconnect("Connection closed");
    socket.onopen = () => {
      send({ protocol: "json", version: 1 });
      for (const id of groups)
        send({
          type: INVOCATION,
          invocationId: String(id),
          target: "AddToGroup",
          arguments: [id],
        });
      ping = setInterval(send, 15_000, { type: PING });
    };
    socket.onmessage = ({ data }) => {
      try {
        for (const frame of String(data).split(separator))
          if (frame) receive(JSON.parse(frame));
        // Reconnect if the server never confirms the subscription.
        if (!pending.size) watchdog.refresh();
      } catch (error) {
        disconnect(errorMessage(error));
      }
    };
  }

  connect();
  return () => {
    close();
    clearTimeout(reconnect);
  };
}
