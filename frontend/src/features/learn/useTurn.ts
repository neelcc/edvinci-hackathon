import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { request, errorText } from "@/lib/api";
import { history, messagesPath, threads, type History } from "./data";
import { readTurn } from "./stream";
export type PendingTurn = { question: string; clientMessageId: string };
const stages: Record<string, string> = {
  resolveQuery: "Resolving question",
  retrieve: "Searching document",
  assessEvidence: "Assessing evidence",
  refineQuery: "Refining search",
  generateAnswer: "Writing answer",
  verifyGrounding: "Checking sources",
  finalize: "Finishing",
};
export function useTurn(doc: string, thread: string, revision: string | null) {
  const client = useQueryClient(),
    active = useRef<AbortController | null>(null),
    last = useRef<PendingTurn | null>(null);
  const [sending, setSending] = useState(false),
    [error, setError] = useState(""),
    [draft, setDraft] = useState(""),
    [stage, setStage] = useState("");
  const send = useCallback(
    async (turn: PendingTurn) => {
      if (active.current || !thread || !revision) return;
      const abort = new AbortController();
      active.current = abort;
      last.current = turn;
      setSending(true);
      setError("");
      setDraft("");
      setStage("Starting");
      let text = "",
        frame = 0;
      try {
        const result = await request(
          messagesPath(doc, thread),
          abort.signal,
          turn,
          "application/x-ndjson",
        );
        const final = await readTurn(result.body, (e) => {
          if (e.event === "progress")
            setStage(stages[e.data.stage] ?? e.data.stage);
          else if (e.event === "reset") {
            text = "";
            setDraft("");
          } else {
            text += e.data.text;
            if (!frame)
              frame = requestAnimationFrame(() => {
                frame = 0;
                setDraft(text);
              });
          }
        });
        abort.signal.throwIfAborted();
        const key = history(doc, thread, revision).queryKey;
        await client.cancelQueries({ queryKey: key });
        client.setQueryData<History>(key, (previous) => {
          const messages = new Map(previous?.messages.map((m) => [m.id, m]));
          for (const m of final.messages) messages.set(m.id, m);
          return {
            activeRevision: revision,
            messages: [...messages.values()].slice(-100),
          };
        });
        last.current = null;
        void client.invalidateQueries({ queryKey: threads(doc).queryKey });
      } catch (e) {
        if (active.current === abort)
          setError(abort.signal.aborted ? "Generation stopped." : errorText(e));
      } finally {
        cancelAnimationFrame(frame);
        if (active.current === abort) {
          active.current = null;
          setSending(false);
          setDraft("");
          setStage("");
        }
      }
    },
    [doc, thread, revision, client],
  );
  useEffect(() => {
    const key = ["first-turn", doc, thread],
      first = client.getQueryData<PendingTurn>(key);
    if (first) {
      client.removeQueries({ queryKey: key, exact: true });
      void send(first);
    }
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [doc, thread, client, send]);
  return {
    sending,
    error,
    draft,
    stage,
    turn: last.current,
    send,
    stop: () => active.current?.abort(),
  };
}
