import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ArrowUpRight,
  BookOpen,
  Files,
  Layers,
  PencilRuler,
  ChevronRight,
  type LucideIcon,
} from "lucide-react";
import { auth } from "../auth/client";
import { documents } from "../documents/data";
import { threads } from "../learn/data";
import { history, labels, testPath } from "../practice/data";
import { detail, list, view, type Detail } from "../recall/data";
import "./home.css";

function recent<T>(rows: T[], date: (row: T) => string) {
  return rows
    .sort((a, b) => Date.parse(date(b)) - Date.parse(date(a)))
    .slice(0, 3);
}
const dateLabel = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});
type Row = {
  title: string;
  subtitle: string;
  path: string;
  date: string;
  score?: string;
};
type RequestState = {
  isPending: boolean;
  isError: boolean;
  refetch: () => unknown;
};

function Activity({
  title,
  empty,
  rows,
  requests,
}: {
  title: string;
  empty: string;
  rows: Row[];
  requests: RequestState[];
}) {
  const failed = requests.filter((q) => q.isError);
  return (
    <section className="home-activity" aria-label={title}>
      <h2>{title}</h2>
      {failed.length > 0 ? (
        <p role="alert">
          Couldn’t load all activity.{" "}
          <button onClick={() => failed.forEach((q) => void q.refetch())}>
            Retry
          </button>
        </p>
      ) : requests.some((q) => q.isPending) ? (
        <p role="status">Loading…</p>
      ) : !rows.length ? (
        <p>{empty}</p>
      ) : (
        rows.map((row) => (
          <Link key={row.path} to={row.path}>
            <div>
              <strong>{row.title}</strong>
              <small>
                {row.subtitle} · {dateLabel.format(new Date(row.date))}
              </small>
            </div>
            {row.score ? <span>{row.score}</span> : <ChevronRight size={16} />}
          </Link>
        ))
      )}
    </section>
  );
}

function Metric({
  icon: Icon,
  value,
  label,
  to,
  action,
  tone,
}: {
  icon: LucideIcon;
  value: number | string;
  label: string;
  to: string;
  action: string;
  tone: string;
}) {
  return (
    <Link to={to} className={"home-metric " + tone}>
      <div>
        <Icon size={22} />
        {action}
        <ArrowUpRight size={17} />
      </div>
      <strong>{value}</strong>
      <span>{label}</span>
    </Link>
  );
}

export default function Home() {
  const name = auth.useSession().data?.user.name.trim().split(/\s+/)[0];
  const library = useQuery({ ...documents, staleTime: 0 });
  const docs = library.data ?? [];
  const names = new Map(docs.map((d) => [d.id, d.name]));
  const chats = useQueries({
    queries: docs.map((d) => ({ ...threads(d.id), staleTime: 0 })),
  });
  const tests = useQueries({
    queries: docs.map((d) => ({ ...history(d.id), staleTime: 0 })),
  });
  const sessions = useQueries({ queries: docs.map((d) => list(d.id)) });
  const conversations = recent(
    chats.flatMap((q) => q.data ?? []),
    (c) => c.updatedAt,
  );
  const completed = tests
    .flatMap((q) => q.data ?? [])
    .filter((t) => t.status === "COMPLETED");
  const submitted = (t: (typeof completed)[number]) =>
    t.submittedAt ?? t.createdAt;
  const results = recent(completed, submitted);
  const allSessions = sessions.flatMap((q) => q.data ?? []);
  const latest = sessions.some((q) => q.isPending || q.isError)
    ? []
    : recent(allSessions, (s) => s.startedAt);
  const scores = useQueries({
    queries: latest.map((s) => ({
      ...detail(s.documentId, s.id),
      enabled: s.status === "COMPLETED",
      select: (row: Detail) => row.feedback,
    })),
  });
  const count = (requests: RequestState[], value: number) =>
    requests.some((q) => q.isError)
      ? "—"
      : requests.some((q) => q.isPending)
        ? "…"
        : value;
  return (
    <div className="page-scroll home-scroll">
      <div className="home-dashboard">
        <header>
          <div>
            <p>
              {new Date().toLocaleDateString(undefined, {
                weekday: "long",
                month: "long",
                day: "numeric",
              })}
            </p>
            <h1>Welcome back{name ? ", " + name : ""}</h1>
          </div>
          <Link className="btn outline-btn" to="/learn/documents">
            <Files size={16} />
            My documents
          </Link>
        </header>
        {library.isPending ? (
          <p role="status">Loading your workspace…</p>
        ) : library.isError ? (
          <p role="alert">
            Couldn’t load your documents.{" "}
            <button onClick={() => void library.refetch()}>Retry</button>
          </p>
        ) : (
          <>
            <div className="home-grid">
              <Metric
                icon={BookOpen}
                value={docs.length}
                label="Total documents"
                to="/learn"
                action="Learn"
                tone="sage"
              />
              <Metric
                icon={PencilRuler}
                value={count(tests, completed.length)}
                label="Completed assessments"
                to="/practice"
                action="Practice"
                tone="peach"
              />
              <Metric
                icon={Layers}
                value={count(
                  sessions,
                  allSessions.filter((s) => s.status === "COMPLETED").length,
                )}
                label="Completed sessions"
                to="/recall"
                action="Recall"
                tone="lilac"
              />
            </div>
            {!docs.length ? (
              <p className="home-empty">
                Your library is empty.{" "}
                <Link to="/learn/documents">Import a document</Link> to get
                started.
              </p>
            ) : (
              <div className="home-grid">
                <Activity
                  title="Learn conversations"
                  empty="Start a chat with a document."
                  requests={chats}
                  rows={conversations.map((c) => ({
                    title: c.title,
                    subtitle: names.get(c.documentId) ?? "Learn",
                    date: c.updatedAt,
                    path: "/learn/chat/" + c.documentId + "/" + c.id,
                  }))}
                />
                <Activity
                  title="Practice results"
                  empty="Complete an assessment to see your score."
                  requests={tests}
                  rows={results.map((t) => ({
                    title: names.get(t.documentId) ?? "Assessment",
                    subtitle: t.parentId ? "Retest" : labels[t.source.type],
                    date: submitted(t),
                    path: testPath(t.documentId, t.id, true),
                    score:
                      t.score === null ? "Unscored" : t.score + " / " + t.count,
                  }))}
                />
                <Activity
                  title="Recall sessions"
                  empty="Teach Pip a topic to start your first session."
                  requests={sessions}
                  rows={latest.map((s, i) => {
                    const q = scores[i],
                      f = q.data;
                    return {
                      title: s.topic,
                      subtitle: names.get(s.documentId) ?? "Recall",
                      date: s.startedAt,
                      path: view(s),
                      score:
                        s.status !== "COMPLETED"
                          ? {
                              PAUSED: "Paused",
                              ACTIVE: "Active",
                              ENDED: "Ended",
                            }[s.status]
                          : q.isError
                            ? "Unavailable"
                            : q.isPending
                              ? "…"
                              : f
                                ? f.score + " / " + f.total
                                : "Unscored",
                    };
                  })}
                />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
