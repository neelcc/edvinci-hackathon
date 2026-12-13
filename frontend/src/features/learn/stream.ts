import type { Message } from "./data";
type Event =
  | { event: "progress"; data: { stage: string } }
  | { event: "token"; data: { text: string } }
  | { event: "reset" | "citations"; data: unknown }
  | { event: "error"; data: { message: string; retryAfter?: string } }
  | { event: "final"; data: { messages: Message[]; replayed: boolean } };
export async function readTurn(
  body: ReadableStream<Uint8Array> | null,
  update: (
    event: Extract<Event, { event: "token" | "progress" }> | { event: "reset" },
  ) => void,
) {
  if (!body) throw Error("No response stream received.");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done)
        throw Error(
          "The response was interrupted. Retry to recover this answer.",
        );
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        const event: Event = JSON.parse(line);
        switch (event.event) {
          case "progress":
          case "token":
            update(event);
            break;
          case "reset":
            update({ event: "reset" });
            break;
          case "error":
            throw Error(
              event.data.message +
                (event.data.retryAfter
                  ? " Retry after " + event.data.retryAfter + " seconds."
                  : ""),
            );
          case "final":
            return event.data;
        }
      }
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}
