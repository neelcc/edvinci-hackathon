import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { motion, useReducedMotion } from "motion/react";
import { Check, BookOpen, RotateCcw, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DocumentRow } from "../documents/data";
import { Sources, type SourceSelection } from "../learn/Sources";
import {
  results,
  testPath,
  percent,
  useGeneration,
  type PracticeResults,
} from "./data";
import { Loading, Problem, Generating } from "./Shared";

export function Results({ doc, id }: { doc: DocumentRow; id: string }) {
  const q = useQuery(results(doc.id, id));
  if (q.isPending) return <Loading>Loading results and explanations…</Loading>;
  if (q.isError && !q.data)
    return <Problem error={q.error} retry={() => void q.refetch()} />;
  return (
    <>
      {q.isRefetchError && (
        <Problem error={q.error} retry={() => void q.refetch()} />
      )}
      <Review doc={doc} result={q.data!} />
    </>
  );
}
function Review({
  doc,
  result: r,
}: {
  doc: DocumentRow;
  result: PracticeResults;
}) {
  const [source, setSource] = useState<SourceSelection | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const reduced = useReducedMotion();
  const outdated = doc.status !== "READY" || r.revision !== doc.revision;
  const generation = useGeneration(doc.id, r.id);
  const child = r.retestId ?? generation.existing?.id;
  const missed = r.questions.filter((q) => q.correct !== q.selected);
  const right = r.questions.filter((q) => q.correct === q.selected);
  if (generation.pending)
    return (
      <div className="pr-scroll">
        <Generating />
      </div>
    );
  return (
    <>
      <div className="pr-scroll">
        <div className="pr-content pr-results">
          <div className="pr-row">
            <strong>{doc.name}</strong>
            <Link to="/practice/results">
              All results <ArrowRight size={14} />
            </Link>
          </div>
          {outdated && (
            <p className="pr-notice">
              Historical result · These excerpts belong to an earlier document
              version.
            </p>
          )}
          {r.parentId && (
            <Link className="pr-child" to={testPath(doc.id, r.parentId, true)}>
              Retest · View original results
            </Link>
          )}
          <header className={"pr-score " + (r.mastered ? "mint" : "peach")}>
            <motion.div
              className="pr-medal"
              initial={{ scale: 0.85, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
            >
              <strong>{percent(r.percentage)}</strong>
              <span>
                {r.score} / {r.count} correct
              </span>
            </motion.div>
            <div>
              <span>
                {r.mastered ? "Mastered" : "Needs Practice"} · Mastery threshold{" "}
                {r.threshold}%
              </span>
              <h1>{r.mastered ? "Nicely done!" : "Let’s build on this."}</h1>
              <p>
                {missed.length
                  ? "Review the reasoning below and try again when you’re ready."
                  : "You got every question right."}
              </p>
            </div>
            {r.mastered && r.percentage >= 90 && !reduced && (
              <div className="pr-confetti" aria-hidden="true">
                {Array.from({ length: 14 }, (_, i) => (
                  <motion.i
                    key={i}
                    style={{ left: i * 7 + 2 + "%" }}
                    initial={{ y: -12 }}
                    animate={{ y: 160, rotate: i * 64, opacity: 0 }}
                    transition={{ duration: 1.4, delay: (i % 4) * 0.1 }}
                  />
                ))}
              </div>
            )}
          </header>
          {r.missedConcepts.length > 0 && (
            <div className="pr-concepts">
              <h3>Missed concepts</h3>
              {r.missedConcepts.map((c) => (
                <span className="pr-pill peach" key={c}>
                  {c}
                </span>
              ))}
            </div>
          )}
          {child ? (
            <Button asChild>
              <Link to={testPath(doc.id, child)}>
                Open retest <ArrowRight size={15} />
              </Link>
            </Button>
          ) : !r.parentId && r.retestAvailable && !outdated ? (
            <Button
              disabled={generation.blocked}
              onClick={() => generation.start(null)}
            >
              <RotateCcw size={15} />
              Practice Weak Concepts
            </Button>
          ) : null}
          <Problem error={generation.error} />
          {generation.historyError && (
            <Problem
              error={generation.historyError}
              retry={generation.refresh}
            />
          )}
          {[missed, right].map(
            (group, k) =>
              group.length > 0 && (
                <section key={k}>
                  <h2>
                    {k ? "Correct answers" : "Incorrect answers"} ·{" "}
                    {group.length}
                  </h2>
                  {group.map((q) => {
                    const option = (id: string) =>
                      id + ". " + q.options.find((o) => o.id === id)?.text;
                    const citations = q.citations.filter(
                      (c) =>
                        c.documentId === doc.id && c.revision === r.revision,
                    );
                    return (
                      <article key={q.id} className="pr-review">
                        <small>
                          Question {r.questions.indexOf(q) + 1} · {q.concept}
                        </small>
                        <h3>{q.question}</h3>
                        {!k && (
                          <p className="peach">
                            Your answer · {option(q.selected)}
                          </p>
                        )}
                        <p className="mint">
                          <Check size={16} />
                          {k ? "Your answer" : "Correct answer"} ·{" "}
                          {option(q.correct)}
                        </p>
                        <p>{q.explanation}</p>
                        {citations.map((c, i) =>
                          outdated ? (
                            <blockquote key={i}>
                              {c.supportingText}{" "}
                              <small>
                                {c.headings.join(" / ")} · Saved excerpt
                              </small>
                            </blockquote>
                          ) : (
                            <button
                              key={i}
                              className="pr-cite"
                              onClick={(e) => {
                                opener.current = e.currentTarget;
                                setSource({ citations, index: i });
                              }}
                            >
                              <BookOpen size={14} />
                              Source {i + 1}
                              {c.pageNumbers.length
                                ? " · p. " + c.pageNumbers.join(", ")
                                : ""}
                            </button>
                          ),
                        )}
                      </article>
                    );
                  })}
                </section>
              ),
          )}
        </div>
      </div>
      {source && !outdated && (
        <Sources
          selection={source}
          select={setSource}
          name={doc.name}
          close={() => {
            setSource(null);
            opener.current?.focus();
          }}
        />
      )}
    </>
  );
}
