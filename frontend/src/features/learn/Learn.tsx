import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUp,
  BookOpen,
  ChevronDown,
  FileText,
  PanelRight,
  Search,
  Square,
} from "lucide-react";
import { useDocuments, fileType, type DocumentRow } from "../documents/data";
import { Button } from "@/components/ui/button";
import { api, errorText } from "@/lib/api";
import { history, conversationsPath, threads, type Conversation } from "./data";
import { Answer } from "./Answer";
import { Sources, type SourceSelection } from "./Sources";
import { useTurn, type PendingTurn } from "./useTurn";
function Selector({
  docs,
  selected,
}: {
  docs: DocumentRow[];
  selected?: DocumentRow;
}) {
  const [open, setOpen] = useState(false),
    [search, setSearch] = useState("");
  const nav = useNavigate(),
    matches = docs.filter(
      (d) =>
        d.status === "READY" &&
        d.name.toLowerCase().includes(search.toLowerCase()),
    );
  return (
    <div
      className="selector"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
      }}
    >
      <Button
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <FileText size={15} />
        {selected?.name ?? "Select a document"}
        <ChevronDown size={14} />
      </Button>
      {open && (
        <div className="doc-menu">
          <label className="search">
            <Search size={14} />
            <input
              autoFocus
              aria-label="Search ready documents"
              placeholder="Search ready documents…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          {matches.map((d) => (
            <button
              key={d.id}
              onClick={() => {
                setOpen(false);
                nav("/learn/chat/" + d.id);
              }}
            >
              <FileText size={15} />
              {d.name}
            </button>
          ))}
          {!matches.length && (
            <p>
              No ready documents found.{" "}
              <Link to="/learn/documents">Open library</Link>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
function Workspace({
  doc,
  docs,
  thread,
}: {
  doc?: DocumentRow;
  docs: DocumentRow[];
  thread: string;
}) {
  const nav = useNavigate(),
    client = useQueryClient(),
    docId = doc?.id ?? "",
    revision = doc?.status === "READY" ? doc.revision : null;
  const q = useQuery(history(docId, thread, revision)),
    stream = useTurn(docId, thread, revision);
  const [question, setQuestion] = useState(""),
    [creating, setCreating] = useState(false),
    [error, setError] = useState("");
  const [source, setSource] = useState<SourceSelection | null>(null);
  const create = useRef<AbortController | null>(null),
    scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true);
  const messages = q.data?.messages,
    empty = !messages?.length && !stream.sending;
  const visibleSources =
    messages
      ?.map((m) =>
        m.revision === revision && !m.citationsStale
          ? m.citations.filter(
              (c) => c.documentId === docId && c.revision === revision,
            )
          : [],
      )
      .filter((group) => group.length)
      .at(-1) ?? [];
  useLayoutEffect(() => {
    if (follow.current && scroll.current)
      scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [messages, stream.sending, stream.draft, stream.stage]);
  useEffect(() => () => create.current?.abort(), []);
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const text = question.trim();
    if (!doc || !revision || !text || stream.sending || create.current) return;
    setError("");
    follow.current = true;
    const turn: PendingTurn =
      stream.turn?.question === text
        ? stream.turn
        : { question: text, clientMessageId: crypto.randomUUID() };
    if (thread) {
      setQuestion("");
      await stream.send(turn);
      return;
    }
    const abort = new AbortController();
    create.current = abort;
    setCreating(true);
    try {
      const t = await api<Conversation>(
        conversationsPath(doc.id),
        abort.signal,
        { title: text.replace(/\s+/g, " ").slice(0, 80) },
      );
      abort.signal.throwIfAborted();
      client.setQueryData(["first-turn", doc.id, t.id], turn);
      client.setQueryData(history(doc.id, t.id, revision).queryKey, {
        activeRevision: revision,
        messages: [],
      });
      void client.invalidateQueries({ queryKey: threads(doc.id).queryKey });
      nav("/learn/chat/" + doc.id + "/" + t.id, { replace: true });
    } catch (e) {
      if (!abort.signal.aborted) setError(errorText(e));
    } finally {
      create.current = null;
      setCreating(false);
    }
  }
  const busy = creating || stream.sending,
    locked = !revision || busy || (!!thread && (q.isPending || q.isError));
  return (
    <div className="learn-layout">
      <section className="chat">
        <div className="chat-bar">
          <div className="chapter">
            <BookOpen size={16} />
            <strong>Learn Mode</strong>
          </div>
          <button
            className="source-toggle"
            aria-pressed={!!source}
            disabled={!visibleSources.length}
            onClick={() =>
              setSource(source ? null : { citations: visibleSources, index: 0 })
            }
          >
            <PanelRight size={15} />
            Show Sources
          </button>
        </div>
        <div
          className="transcript"
          ref={scroll}
          onScroll={() => {
            const el = scroll.current;
            if (el)
              follow.current =
                el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          <div className={"chat-inner " + (empty ? "is-empty" : "")}>
            {thread && q.isPending ? (
              <p role="status">Loading conversation…</p>
            ) : thread && q.isError ? (
              <p role="alert">
                {q.error.message}{" "}
                <button onClick={() => void q.refetch()}>Retry</button>
              </p>
            ) : empty ? (
              <div className="start-chat">
                <div className="book-tile">
                  <BookOpen size={26} strokeWidth={1.5} />
                </div>
                <h1>
                  {thread
                    ? "Continue your conversation"
                    : "Start a conversation"}
                </h1>
                <p>
                  {doc
                    ? "Ask a question grounded in your selected document."
                    : "Choose a ready document to start learning."}
                </p>
                {!thread && <Selector docs={docs} selected={doc} />}
              </div>
            ) : null}
            {messages?.map((m) => (
              <Answer
                key={m.id}
                message={m}
                documentId={docId}
                revision={revision}
                select={setSource}
              />
            ))}
            {stream.sending && (
              <>
                <article className="user-turn">{stream.turn?.question}</article>
                <article className="answer">
                  <div className="author">
                    SnowCode <small>Provisional</small>
                  </div>
                  <span role="status" className="stream-stage">
                    {stream.stage}…
                  </span>
                  <p className="draft">{stream.draft}</p>
                </article>
              </>
            )}
          </div>
        </div>
        <div className="compose-wrap">
          {(error || stream.error) && (
            <div role="alert">
              {error || stream.error}{" "}
              {stream.turn && (
                <button
                  onClick={() => void stream.send(stream.turn!)}
                  disabled={locked}
                >
                  Retry question
                </button>
              )}
            </div>
          )}
          <form className="composer" onSubmit={submit}>
            <textarea
              aria-label="Question"
              placeholder={
                doc
                  ? "Ask about this document…"
                  : "Select a document to ask a question…"
              }
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              maxLength={1000}
              disabled={locked}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  void submit();
                }
              }}
            />
            <div>
              <span className="ground">
                <FileText size={13} />
                {doc ? doc.name : "No document selected"}
                {doc && <small> · {fileType(doc.mimeType)}</small>}
              </span>
              {stream.sending ? (
                <Button
                  type="button"
                  aria-label="Stop generation"
                  size="icon"
                  onClick={stream.stop}
                >
                  <Square size={13} />
                </Button>
              ) : (
                <Button
                  aria-label="Send question"
                  size="icon"
                  disabled={locked || !question.trim()}
                >
                  <ArrowUp size={17} />
                </Button>
              )}
            </div>
          </form>
          {doc && !revision && (
            <small>This document must be ready to accept questions.</small>
          )}
        </div>
      </section>
      {source && doc && (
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
export default function Learn() {
  const { documentId, conversationId } = useParams(),
    docs = useDocuments();
  if (docs.isPending) return <p className="loading">Loading documents…</p>;
  if (docs.isError)
    return (
      <p className="loading" role="alert">
        {docs.error.message}{" "}
        <button onClick={() => void docs.refetch()}>Retry</button>
      </p>
    );
  const doc = docs.data.find((d) => d.id === documentId);
  if (documentId && (!doc || (!conversationId && doc.status !== "READY")))
    return (
      <p className="loading">
        This document is unavailable for a new conversation.{" "}
        <Link to="/learn">Choose a ready document</Link>
      </p>
    );
  return (
    <Workspace
      key={[documentId, conversationId, doc?.revision, doc?.status].join("/")}
      doc={doc}
      docs={docs.data}
      thread={conversationId ?? ""}
    />
  );
}
