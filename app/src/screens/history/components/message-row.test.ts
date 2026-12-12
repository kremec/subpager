import { expect, mock, test } from "bun:test";
import type { ReactElement, ReactNode } from "react";

import { formatReceivedAt } from "@/pager/format-message";
import type { PagerMessage } from "@/pager/types";

const share = mock(async (_content: { message: string }) => {});
mock.module("react-native", () => ({
  Pressable: "Pressable",
  Share: { share },
  View: "View",
}));
mock.module("@/components/ui/toast", () => ({ showErrorToast: mock() }));
mock.module("@/components/ui/typography", () => ({ Typography: "Typography" }));
mock.module("@/screens/history/components/message-content", () => ({
  MessageContent: "MessageContent",
}));
mock.module("@/screens/history/components/spin-report", () => ({
  SpinReport: "SpinReport",
}));
mock.module("@/theme/use-theme", () => ({
  useTheme: () => ({ colors: {}, spacing: { xs: 4, sm: 8, lg: 16 } }),
}));

const { MessageRow } = await import("@/screens/history/components/message-row");

interface ElementProps {
  children?: ReactNode;
}

test("reception history hides saved echoes and keeps later pagings in chronological order", () => {
  const message: PagerMessage = {
    id: "event",
    receptions: [
      {
        ric: 790193,
        time: "2026-10-12T15:01:02.001Z",
        unitName: "PGD Example",
      },
      { ric: 790193, time: "2026-10-12T15:00:03Z" },
      { ric: 790193, time: "2026-10-12T15:00:32Z" },
      { ric: 790193, time: "2026-10-12T15:01:02Z" },
      { ric: 790113, time: "2026-10-12T15:00:01Z" },
      { ric: 790113, time: "2026-10-12T15:00:03Z" },
      { ric: 790193, time: "2026-10-12T15:00:02Z", unitName: "PGD Example" },
    ],
    function: 0,
    type: "alpha",
    content: "One stored message",
  };
  // Hermes does not implement Array.prototype.toSorted.
  Object.defineProperty(message.receptions, "toSorted", { value: undefined });
  // oxlint-disable-next-line react-hooks/rules-of-hooks -- Exercise the component with its theme mocked.
  const row = MessageRow({ message }) as ReactElement<ElementProps>;
  const children = row.props.children as ReactElement<ElementProps>[];
  const receptions = children[0]!.props
    .children as ReactElement<ElementProps>[];
  expect(
    receptions.map((reception) =>
      (reception.props.children as ReactElement<ElementProps>[]).map(
        (label) => label.props.children,
      ),
    ),
  ).toEqual([
    ["790113", formatReceivedAt("2026-10-12T15:00:01Z")],
    ["PGD Example", formatReceivedAt("2026-10-12T15:00:02Z")],
    ["PGD Example", formatReceivedAt("2026-10-12T15:01:02.001Z")],
  ]);
  expect(children[1]!.type).toBe("MessageContent");
  expect(message.receptions[0]!.time).toBe("2026-10-12T15:01:02.001Z");
  expect(message.receptions).toHaveLength(7);
});

test("long press shares dispatch text, full unit names, map, and SPIN report as plain text", () => {
  const time = "2026-10-12T15:00:01Z";
  const unitName = "PGD An Example With a Very Long Unit Name";
  const message: PagerMessage = {
    id: "event",
    receptions: [
      { ric: 2, time, unitName },
      { ric: 2, time: "2026-10-12T15:00:03Z", unitName },
      { ric: 3, time },
    ],
    function: 0,
    type: "alpha",
    content: "Dispatch<CR><LF>Example Street",
    location: "Example Street",
  };
  // oxlint-disable-next-line react-hooks/rules-of-hooks -- Exercise the component with its theme mocked.
  const row = MessageRow({
    message,
    spinEvent: {
      id: "report",
      eventAt: time,
      title: "Example incident",
      description: "Report details.",
      latitude: 46,
      longitude: 15,
    },
  }) as ReactElement<{ onLongPress: () => void }>;
  row.props.onLongPress();

  expect(share).toHaveBeenCalledTimes(1);
  expect(share).toHaveBeenCalledWith({
    message: [
      "Dispatch Example Street",
      `Received by\n• ${unitName} — ${formatReceivedAt(time)}\n• 3 — ${formatReceivedAt(time)}`,
      "Map: https://www.google.com/maps/search/?api=1&query=Example%20Street%2C%20Slovenija",
      `SPIN: Example incident — ${formatReceivedAt(time)}\nReport details.\nhttps://spin3.sos112.si/javno/zemljevid/report\nApproximate location: https://www.google.com/maps/search/?api=1&query=46,15`,
    ].join("\n\n"),
  });
});
