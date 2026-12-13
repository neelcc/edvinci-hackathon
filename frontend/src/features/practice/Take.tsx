import { useRef, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { ArrowLeft, ArrowRight, Check, CloudOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { auth } from "../auth/client";
import type { DocumentRow } from "../documents/data";
import {
  assessment,
  testPath,
  useSubmission,
  type PracticeTest,
  type SubmitPractice,
} from "./data";
import { Problem, Loading, Mascot } from "./Shared";

export function Take({ doc, id }: { doc: DocumentRow; id: string }) {
  const query = useQuery(assessment(doc.id, id));
  if (query.isPending) return <Loading>Opening your test…</Loading>;
  if (query.isError && !query.data)
    return <Problem error={query.error} retry={() => void query.refetch()} />;
  if (query.data!.status === "COMPLETED")
    return <Navigate replace to={testPath(doc.id, id, true)} />;
  return <Questions test={query.data!} doc={doc} />;
}

type Answers = SubmitPractice["answers"];
function restore(key: string, test: PracticeTest) {
  const answers: Answers = {};
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "{}");
    for (const q of test.questions)
      if (q.options.some((o) => o.id === stored[q.id]))
        answers[q.id] = stored[q.id];
  } catch {
    /* Unknown or unavailable storage. Continue in memory. */
  }
  return answers;
}
function Questions({ test, doc }: { test: PracticeTest; doc: DocumentRow }) {
  const { data } = auth.useSession();
  const key = ["snowcode", "practice", data?.user.id, doc.id, test.id].join(
    ":",
  );
  const [answers, setAnswers] = useState(() => restore(key, test));
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      test.questions.findIndex((q) => !answers[q.id]),
    ),
  );
  const [storageError, setStorageError] = useState(false);
  const [review, setReview] = useState(false);
  const client = useQueryClient();
  const submit = useSubmission(doc.id, test.id),
    navigate = useNavigate();
  const pending =
    useIsMutating({ mutationKey: ["submit", doc.id, test.id] }) > 0;
  const heading = useRef<HTMLHeadingElement>(null);
  const q = test.questions[index],
    answered = Object.keys(answers).length,
    left = test.count - answered;
  function jump(i: number) {
    setReview(false);
    setIndex(i);
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: "nearest" });
    });
  }
  function finish() {
    if (
      pending ||
      client.isMutating({ mutationKey: ["submit", doc.id, test.id] })
    )
      return;
    if (left) {
      setReview(true);
      return;
    }
    submit.mutate(
      { answers },
      {
        onSuccess: () => {
          try {
            localStorage.removeItem(key);
          } catch {
            /* Storage may be disabled. */
          }
          navigate(testPath(doc.id, test.id, true), { replace: true });
        },
      },
    );
  }
  return (
    <div className="pr-scroll">
      <div className="pr-content pr-taking">
        <div className="pr-row">
          <strong>{doc.name}</strong>
          {!pending && (
            <Link to="/practice/history">
              {storageError ? "Exit without saving" : "Save & exit"}
            </Link>
          )}
        </div>
        {test.parentId && (
          <Link className="pr-child" to={testPath(doc.id, test.parentId, true)}>
            Retest · View original results
          </Link>
        )}
        <div className="pr-columns">
          <section>
            <div className="pr-row">
              <span>
                Question {index + 1} of {test.count}
              </span>
              <span className="pr-pill lavender">{q.difficulty}</span>
            </div>
            <progress
              value={index + 1}
              max={test.count}
              aria-label="Question progress"
            />
            <motion.div
              key={q.id}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18 }}
            >
              <h1 tabIndex={-1} ref={heading} id="pr-question">
                {q.question}
              </h1>
              <fieldset
                disabled={pending}
                aria-labelledby="pr-question"
                className="pr-options"
              >
                {q.options.map((o) => (
                  <label key={o.id}>
                    <input
                      type="radio"
                      name={q.id}
                      value={o.id}
                      checked={answers[q.id] === o.id}
                      onChange={() => {
                        const next = { ...answers, [q.id]: o.id };
                        setAnswers(next);
                        setReview(false);
                        try {
                          localStorage.setItem(key, JSON.stringify(next));
                          setStorageError(false);
                        } catch {
                          setStorageError(true);
                        }
                      }}
                    />
                    <span>{o.id}</span>
                    <div>{o.text}</div>
                    {answers[q.id] === o.id && (
                      <motion.span
                        className="pr-tick"
                        initial={{ scale: 0.7 }}
                        animate={{ scale: 1 }}
                      >
                        <Check size={15} />
                      </motion.span>
                    )}
                  </label>
                ))}
              </fieldset>
            </motion.div>
            <div className="pr-row pr-actions">
              <Button
                variant="outline"
                disabled={!index || pending}
                onClick={() => jump(index - 1)}
              >
                <ArrowLeft size={15} /> Previous
              </Button>
              {index + 1 < test.count ? (
                <Button disabled={pending} onClick={() => jump(index + 1)}>
                  Next <ArrowRight size={15} />
                </Button>
              ) : (
                <Button disabled={pending} onClick={finish}>
                  {pending ? "Submitting…" : "Submit test"}
                </Button>
              )}
            </div>
            {review && (
              <div className="pr-notice" role="alert">
                You have {left} unanswered{" "}
                {left === 1 ? "question" : "questions"}. Answer every question
                before submitting.
                <Button
                  variant="outline"
                  onClick={() =>
                    jump(test.questions.findIndex((t) => !answers[t.id]))
                  }
                >
                  Review unanswered
                </Button>
              </div>
            )}
            {storageError && (
              <p role="alert">
                <CloudOff size={15} /> Draft storage unavailable. Stay on this
                page to keep your answers.
              </p>
            )}
            <Problem error={submit.error} />
          </section>
          <aside aria-label="Question navigator">
            <h2>Questions</h2>
            <p aria-live="polite">
              {answered} answered · {left} unanswered
            </p>
            <div className="pr-grid">
              {test.questions.map((t, i) => (
                <button
                  key={t.id}
                  disabled={pending}
                  aria-current={index === i ? "step" : undefined}
                  aria-label={
                    "Question " +
                    (i + 1) +
                    (answers[t.id] ? ", answered" : ", unanswered")
                  }
                  className={answers[t.id] ? "mint" : ""}
                  onClick={() => jump(i)}
                >
                  {i + 1}
                </button>
              ))}
            </div>
            <div className="pr-buddy">
              <Mascot />
              <small>
                {left === 0
                  ? "All set! Check your answers."
                  : "One question at a time."}
              </small>
            </div>
            {!left && index + 1 < test.count && (
              <Button disabled={pending} onClick={finish}>
                {pending ? "Submitting…" : "Submit test"}
              </Button>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
