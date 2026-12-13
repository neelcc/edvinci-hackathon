import { lazy, memo, Suspense } from "react";
import type { Message } from "./data";
import type { SourceSelection } from "./Sources";
const MarkdownBody = lazy(() => import("./MarkdownBody"));
export const Answer = memo(function Answer({
  message,
  documentId,
  revision,
  select,
}: {
  message: Message;
  documentId: string;
  revision: string | null;
  select: (s: SourceSelection) => void;
}) {
  const assistant = message.role === "ASSISTANT",
    stale = message.citationsStale || message.revision !== revision;
  const citations = stale
    ? []
    : message.citations.filter(
        (c) => c.documentId === documentId && c.revision === revision,
      );
  return (
    <article className={assistant ? "answer" : "user-turn"}>
      {assistant && (
        <div className="author">
          SnowCode{" "}
          <small>
            {message.status === "PARTIALLY_ANSWERED"
              ? "Partial coverage"
              : message.status === "INSUFFICIENT_EVIDENCE"
                ? "Insufficient evidence"
                : "Source checked"}
          </small>
        </div>
      )}
      {assistant ? (
        <div className="markdown">
          <Suspense fallback={<p>{message.content}</p>}>
            <MarkdownBody content={message.content} />
          </Suspense>
          {citations.map((c, i) => (
            <button
              key={i}
              className="cite"
              aria-label={"Open citation " + (i + 1)}
              title={c.supportingText}
              onClick={() => select({ citations, index: i })}
            >
              [{i + 1}]
            </button>
          ))}
        </div>
      ) : (
        message.content
      )}
      {assistant && stale && (
        <small>Sources belong to an older document revision.</small>
      )}
    </article>
  );
});
