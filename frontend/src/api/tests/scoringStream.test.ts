import { EventSourceParserStream } from "eventsource-parser/stream";
import { describe, expect, it } from "vitest";
import { scoringEvent } from "../scoringStream";

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

// The run's events in text sent in these chunks, read as App reads the stream.
async function read(...chunks: string[]) {
  const text = new ReadableStream<string>({
    start: (controller) => {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  const reader = text.pipeThrough(new EventSourceParserStream()).getReader();
  const events = [];
  for (let next = await reader.read(); !next.done; next = await reader.read()) events.push(scoringEvent(next.value));
  return events.filter(Boolean);
}

describe("scoringEvent", () => {
  it("reads an event split across chunks once it's whole", async () => {
    const text = `${sse("progress", { scored: 10, total: 40, found: 2 })}${sse("done", { counts: { yours: 1, more: 2, applied: 0 } })}`;
    expect(await read(text.slice(0, 50), text.slice(50, 70), text.slice(70))).toEqual([
      { type: "progress", scored: 10, total: 40, found: 2 },
      { type: "done", counts: { yours: 1, more: 2, applied: 0 } },
    ]);
  });

  it("takes CRLF line ends, joined data lines and comments, and skips what it doesn't know", async () => {
    const text =
      ': keep-alive\r\n\r\nevent: done\r\ndata: {"counts":\r\ndata: {"yours":3,"more":9,"applied":1}}\r\n\r\nevent: odd\ndata: {}\n\nevent: progress\ndata: not json\n\n';
    expect(await read(text)).toEqual([{ type: "done", counts: { yours: 3, more: 9, applied: 1 } }]);
  });

  it("gives a failed run a calm sentence even when the server sends none", async () => {
    expect(await read(sse("failed", {}))).toEqual([{ type: "failed", error: expect.stringContaining("couldn’t finish scoring") }]);
    expect(await read(sse("failed", { error: "Scoring stopped." }))).toEqual([{ type: "failed", error: "Scoring stopped." }]);
  });
});
