import { useState, useEffect } from "react";
import { Routes, Route, Link, useParams, Navigate } from "react-router-dom";
import {
  useQueries,
  useQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { ArrowRight, Headphones, BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { documents, type DocumentRow } from "../documents/data";
import { Sources, type SourceSelection } from "../learn/Sources";
import { Notice } from "./Notice";
import { list, detail, view, finish, clock, limit, type Detail } from "./data";
import { Studio } from "./Studio";
import "./recall.css";

// List rows omit feedback. Only incomplete reviews need a detail check to distinguish a limited score from no score.
function IncompleteReview({ doc, id }: { doc: string; id: string }) {
  const q = useQuery({
    ...detail(doc, id),
    staleTime: Infinity,
    select: (row) => row.feedback !== null,
  });
  if (q.isError) return "Review status unavailable";
  if (q.isPending) return "Checking feedback…";
  return q.data ? "Feedback ready · limited confidence" : "No score";
}
function History({
  docs,
  feedback = false,
}: {
  docs: DocumentRow[];
  feedback?: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  const queries = useQueries({ queries: docs.map((d) => list(d.id)) });
  const sessions = queries
    .flatMap((q, i) =>
      (q.data ?? [])
        .filter((s) => s.documentId === docs[i].id)
        .map((s) => ({ s, doc: docs[i] })),
    )
    .filter(({ s }) => !feedback || s.endedAt)
    .sort((a, b) => Date.parse(b.s.startedAt) - Date.parse(a.s.startedAt));
  const hasOpen = sessions.some(({ s }) => !s.endedAt);
  useEffect(() => {
    if (!hasOpen) return;
    const timer = setInterval(() => setNow(Date.now()), 10000);
    return () => clearInterval(timer);
  }, [hasOpen]);
  const failed = queries.find((q) => q.isError);
  return (
    <div className="rc-page">
      <section>
        <h1>{feedback ? "Past Feedback" : "Session History"}</h1>
        {failed && (
          <Notice error={failed.error} retry={() => void failed.refetch()} />
        )}
        {queries.some((q) => q.isPending) ? (
          <p role="status">Loading sessions…</p>
        ) : (
          !sessions.length &&
          !failed && (
            <p>
              {feedback
                ? "End a session to see your feedback."
                : "You haven’t started a session yet."}{" "}
              <Link to="/recall">New Session</Link>
            </p>
          )
        )}
        {sessions.map(({ s, doc }) => (
          <Link key={s.id} className="rc-entry" to={view(s)}>
            <Headphones size={19} className="rc-history-icon" />
            <div>
              <strong>{s.topic}</strong>
              <small>
                {doc.name} · {new Date(s.startedAt).toLocaleString()}
              </small>
              <small className="rc-meta">
                {clock(
                  s.endedAt
                    ? Date.parse(s.endedAt) - Date.parse(s.startedAt)
                    : Math.min(limit, now - Date.parse(s.startedAt)),
                )}{" "}
                · {s.status.toLowerCase()} ·{" "}
                {s.status === "COMPLETED" ? (
                  s.incomplete ? (
                    <IncompleteReview doc={doc.id} id={s.id} />
                  ) : (
                    "Feedback ready"
                  )
                ) : s.status === "ENDED" ? (
                  "Feedback pending"
                ) : (
                  "Not evaluated"
                )}
              </small>
            </div>
            <span>
              {s.status === "ENDED"
                ? "Finish review"
                : s.endedAt
                  ? "Review"
                  : now - Date.parse(s.startedAt) >= limit ||
                      doc.revision !== s.revision ||
                      doc.status !== "READY"
                    ? "End session"
                    : s.status === "PAUSED"
                      ? "Resume"
                      : "Open"}
            </span>
            <ArrowRight size={16} />
          </Link>
        ))}
      </section>
    </div>
  );
}
function Saved({ docs }: { docs: DocumentRow[] }) {
  const { doc = "", id = "" } = useParams();
  const d = docs.find((d) => d.id === doc);
  const q = useQuery({ ...detail(doc, id), enabled: !!d });
  if (!d) return <p className="loading">Document unavailable.</p>;
  if (!q.data)
    return q.isError ? (
      <Notice error={q.error} retry={() => void q.refetch()} />
    ) : (
      <p className="loading">Opening session…</p>
    );
  return q.data.endedAt ? (
    <Feedback key={id} session={q.data} doc={d} />
  ) : (
    <Studio key={id} docs={[d]} saved={q.data} />
  );
}
function Feedback({ session: s, doc }: { session: Detail; doc: DocumentRow }) {
  const [source, setSource] = useState<SourceSelection | null>(null);
  const client = useQueryClient();
  const retry = useMutation({
    mutationFn: () => finish(s),
    onSuccess: (r) => {
      client.setQueryData(detail(doc.id, r.id).queryKey, r);
      void client.invalidateQueries({ queryKey: list(doc.id).queryKey });
    },
  });
  const f = s.feedback,
    stale = doc.status !== "READY" || doc.revision !== s.revision;
  return (
    <div className="learn-layout">
      <div className="rc-page">
        <section>
          <small>
            Recall feedback · {doc.name} ·{" "}
            {new Date(s.startedAt).toLocaleDateString()}
          </small>
          <h1>{s.topic}</h1>
          {s.incomplete && (
            <p className="rc-confidence">
              <strong>Limited confidence. </strong> Some speech may be missing
              or interrupted. Only complete student turns count.
            </p>
          )}
          {stale && <p>Historical version · Sources are saved excerpts.</p>}
          {s.status === "ENDED" ? (
            <>
              <p>Your session is saved. Finish the review to see feedback.</p>
              <Button disabled={retry.isPending} onClick={() => retry.mutate()}>
                {retry.isPending ? "Reviewing…" : "Retry feedback"}
              </Button>
              {retry.error && <Notice error={retry.error} />}
            </>
          ) : !f ? (
            <p>
              No complete explanation was available to assess. No score was
              assigned.
            </p>
          ) : (
            <>
              <div className="rc-grade">
                <strong>
                  {f.score} / {f.total}
                </strong>
                <div>
                  <h2>Concepts explained correctly</h2>
                  <p>
                    One point per correct concept. Missing ideas and
                    misconceptions earn zero. This AI estimate covers only the
                    ideas sampled here, not overall ability.
                  </p>
                </div>
              </div>
              {(["correct", "missing", "misconception"] as const).map(
                (kind) => (
                  <div key={kind} className={"rc-findings " + kind}>
                    <h2>
                      {
                        {
                          correct: "Explained well",
                          missing: "Missing concepts",
                          misconception: "Misconceptions",
                        }[kind]
                      }
                    </h2>
                    {!f.findings.some((a) => a.kind === kind) && (
                      <p>None identified in this review.</p>
                    )}
                    {f.findings
                      .filter((a) => a.kind === kind)
                      .map((a, i) => {
                        const citations = a.citations.filter(
                          (c) =>
                            c.documentId === doc.id &&
                            c.revision === s.revision,
                        );
                        return (
                          <article key={i}>
                            <strong>{a.concept}</strong>
                            {a.studentQuote && (
                              <blockquote>“{a.studentQuote}”</blockquote>
                            )}
                            <p>{a.note}</p>
                            {citations.map((c, index) =>
                              stale ? (
                                <blockquote key={index}>
                                  {c.supportingText}
                                </blockquote>
                              ) : (
                                <Button
                                  variant="ghost"
                                  key={index}
                                  onClick={() =>
                                    setSource({ citations, index })
                                  }
                                >
                                  <BookOpen size={14} />
                                  Source {index + 1}{" "}
                                  {c.pageNumbers.length
                                    ? "· p. " + c.pageNumbers.join(", ")
                                    : ""}
                                </Button>
                              ),
                            )}
                          </article>
                        );
                      })}
                  </div>
                ),
              )}
              <h2>Communication clarity</h2>
              <p>{f.clarity}</p>
              {!!f.revisionTopics.length && (
                <>
                  <h2>Review next</h2>
                  <p>{f.revisionTopics.join(" · ")}</p>
                </>
              )}
            </>
          )}
          <details>
            <summary>Session transcript ({s.turns.length})</summary>
            {s.turns.map((t, i) => (
              <p key={i}>
                <b>
                  {t.role === "student" ? "You" : "Pip"}
                  {t.partial ? " (partial)" : ""}
                </b>{" "}
                {t.text}
              </p>
            ))}
          </details>
          <Button asChild>
            <Link to="/recall">
              Start another session <ArrowRight size={15} />
            </Link>
          </Button>
        </section>
      </div>
      {source && !stale && (
        <Sources
          name={doc.name}
          selection={source}
          select={setSource}
          close={() => setSource(null)}
        />
      )}
    </div>
  );
}
export default function Recall() {
  const docs = useQuery({ ...documents, staleTime: 0 });
  if (!docs.data)
    return docs.isError ? (
      <Notice error={docs.error} retry={() => void docs.refetch()} />
    ) : (
      <p className="loading">Loading documents…</p>
    );
  return (
    <MotionConfig reducedMotion="user">
      <Routes>
        <Route index element={<Studio docs={docs.data} />} />
        <Route path="history" element={<History docs={docs.data} />} />
        <Route
          path="feedback"
          element={<History docs={docs.data} feedback />}
        />
        <Route path="session/:doc/:id" element={<Saved docs={docs.data} />} />
        <Route path="feedback/:doc/:id" element={<Saved docs={docs.data} />} />
        <Route path="*" element={<Navigate to="/recall" replace />} />
      </Routes>
    </MotionConfig>
  );
}
