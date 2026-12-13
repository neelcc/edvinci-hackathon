import { Routes, Route, Link, Navigate, useParams } from "react-router-dom";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ArrowRight, ChevronRight, FileText, RotateCcw } from "lucide-react";
import { MotionConfig } from "motion/react";
import { documents, type DocumentRow } from "../documents/data";
import { history, labels, percent, testPath } from "./data";
import { Loading, Problem } from "./Shared";
import { Create } from "./Create";
import { Take } from "./Take";
import { Results } from "./Results";
import "./practice.css";

function History({
  docs,
  recent = false,
  completed = false,
}: {
  docs: DocumentRow[];
  recent?: boolean;
  completed?: boolean;
}) {
  const queries = useQueries({ queries: docs.map((d) => history(d.id)) });
  const rows = queries
    .flatMap((q, i) =>
      (q.data ?? [])
        .filter((t) => t.documentId === docs[i].id)
        .map((test) => ({ test, doc: docs[i] })),
    )
    .filter(({ test }) => !completed || test.status === "COMPLETED")
    .sort(
      (a, b) => Date.parse(b.test.createdAt) - Date.parse(a.test.createdAt),
    );
  const loading = queries.some((q) => q.isPending);
  const failed = queries.find((q) => q.isError);
  return (
    <section className="pr-history">
      <div className="pr-row">
        {recent ? (
          <>
            <h2>Recent assessments</h2>
            <Link to="/practice/history">
              View all <ArrowRight size={14} />
            </Link>
          </>
        ) : (
          <>
            <h1>{completed ? "Results" : "Past Assessments"}</h1>
            <Link to="/practice">
              New Assessment <ArrowRight size={14} />
            </Link>
          </>
        )}
      </div>
      {loading && <Loading>Loading assessment history…</Loading>}
      {failed && (
        <Problem
          error={failed.error}
          retry={() =>
            queries.filter((q) => q.isError).forEach((q) => void q.refetch())
          }
        />
      )}
      {!rows.length && !failed && !loading && (
        <p className="pr-empty">
          {completed
            ? "Your scores and explanations will appear here after submission."
            : "Your tests will appear here. You can pause and come back anytime."}
        </p>
      )}
      {rows.slice(0, recent ? 3 : undefined).map(({ test: t, doc }) => {
        const done = t.status === "COMPLETED";
        return (
          <article key={t.id} className="pr-entry">
            <Link to={testPath(doc.id, t.id, done)}>
              <span
                className={"pr-icon " + (t.parentId ? "peach" : "lavender")}
              >
                {t.parentId ? <RotateCcw size={17} /> : <FileText size={17} />}
              </span>
              <div className="pr-name">
                <strong>{doc.name}</strong>
                <small>
                  {t.parentId ? "Retest · " : ""}
                  {labels[t.source.type]} · {t.count} question
                  {t.count === 1 ? "" : "s"} ·{" "}
                  {new Date(t.createdAt).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })}
                </small>
              </div>
              {done && (
                <strong>
                  {t.score}/{t.count} · {percent(t.percentage!)}
                </strong>
              )}
              <span
                className={
                  "pr-pill " +
                  (!done ? "lavender" : t.mastered ? "mint" : "peach")
                }
              >
                {!done
                  ? "In progress"
                  : t.mastered
                    ? "Mastered"
                    : "Needs practice"}
              </span>
              <ChevronRight size={16} />
            </Link>
            {t.retestId && (
              <Link className="pr-child" to={testPath(doc.id, t.retestId)}>
                Open retest <ArrowRight size={13} />
              </Link>
            )}
          </article>
        );
      })}
    </section>
  );
}
function Detail({
  docs,
  review = false,
}: {
  docs: DocumentRow[];
  review?: boolean;
}) {
  const { documentId, id } = useParams();
  const doc = docs.find((d) => d.id === documentId);
  if (!doc || !id)
    return (
      <div className="loading" role="alert">
        Document unavailable.{" "}
        <Link to="/practice/history">Back to history</Link>
      </div>
    );
  return review ? (
    <Results key={id} doc={doc} id={id} />
  ) : (
    <Take key={id} doc={doc} id={id} />
  );
}
export default function Practice() {
  const q = useQuery({ ...documents, staleTime: 0 });
  if (q.isError && !q.data)
    return <Problem error={q.error} retry={() => void q.refetch()} />;
  if (q.isPending) return <Loading>Loading documents…</Loading>;
  const docs = q.data!;
  return (
    <MotionConfig reducedMotion="user">
      {q.isRefetchError && (
        <Problem error={q.error} retry={() => void q.refetch()} />
      )}
      <div className="practice">
        <Routes>
          <Route
            index
            element={
              <div className="pr-scroll">
                <div className="pr-content">
                  <Create docs={docs} />
                  <History recent docs={docs} />
                </div>
              </div>
            }
          />
          {["history", "results"].map((path) => (
            <Route
              key={path}
              path={path}
              element={
                <div className="pr-scroll">
                  <div className="pr-content">
                    <History docs={docs} completed={path === "results"} />
                  </div>
                </div>
              }
            />
          ))}
          <Route path="test/:documentId/:id" element={<Detail docs={docs} />} />
          <Route
            path="results/:documentId/:id"
            element={<Detail docs={docs} review />}
          />
          <Route path="*" element={<Navigate to="/practice" replace />} />
        </Routes>
      </div>
    </MotionConfig>
  );
}
