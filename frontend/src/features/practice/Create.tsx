import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  BookMarked,
  MessagesSquare,
  Check,
  ArrowRight,
  Minus,
  Plus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { DocumentSelector } from "@/components/DocumentSelector";
import type { DocumentRow } from "../documents/data";
import { threads } from "../learn/data";
import {
  type Attempt,
  setupKey,
  labels,
  outline,
  useGeneration,
  type PracticeSource,
} from "./data";
import { Mascot, Loading, Generating, Problem } from "./Shared";

const modes = [
  ["document", BookOpen, "lavender", "Cover the full text"],
  ["section", BookMarked, "peach", "Focus on one area"],
  ["conversation", MessagesSquare, "mint", "Review a past chat"],
] as const;

export function Create({ docs }: { docs: DocumentRow[] }) {
  const client = useQueryClient();
  const [selected, setSelected] = useState(
    () => client.getQueryData<Attempt>(setupKey)?.doc ?? "",
  );
  const ready = docs.filter((d) => d.status === "READY");
  const doc = ready.find((d) => d.id === selected) ?? ready[0];
  return (
    <>
      <header className="pr-hero">
        <div>
          <h1>
            Ready for a little
            <br />
            brain workout?
          </h1>
          <p>Pick a source and make a test your own.</p>
        </div>
        <Mascot />
      </header>
      {doc ? (
        <Setup key={doc.id} doc={doc} docs={docs} select={setSelected} />
      ) : (
        <p className="pr-empty">
          You’ll need a ready document first.{" "}
          <Link to="/learn/documents">Open library</Link>
        </p>
      )}
    </>
  );
}
function Setup({
  doc,
  docs,
  select,
}: {
  doc: DocumentRow;
  docs: DocumentRow[];
  select: (id: string) => void;
}) {
  const client = useQueryClient();
  const last = client.getQueryData<Attempt>(setupKey);
  const saved = last?.doc === doc.id ? last : undefined;
  const [type, setType] = useState<PracticeSource["type"]>(
    saved?.type ?? "document",
  );
  const [selection, setSelection] = useState(saved?.selection ?? ""),
    [text, setText] = useState(saved?.text ?? ""),
    [chat, setChat] = useState(saved?.chat ?? "");
  const [count, setCount] = useState(saved?.count ?? "10");
  const sections = useQuery({
    ...outline(doc.id, doc.revision),
    enabled: type === "section",
  });
  const conversations = useQuery({
    ...threads(doc.id),
    enabled: type === "conversation",
  });
  const gen = useGeneration(doc.id);
  const n = Number(count),
    valid = Number.isInteger(n) && n >= 1 && n <= 20;
  const options =
    sections.data?.revision === doc.revision ? sections.data.sections : [];
  const chats =
    conversations.data?.filter((c) => c.documentId === doc.id) ?? [];
  const source: PracticeSource =
    type === "section"
      ? { type, selection: selection || text.trim() }
      : type === "conversation"
        ? { type, conversationId: chat }
        : { type };
  const canGenerate =
    valid &&
    !gen.blocked &&
    (type === "document" ||
      (type === "section"
        ? !!text.trim() || options.some((s) => s.id === selection)
        : chats.some((c) => c.id === chat)));
  if (gen.pending) return <Generating />;
  return (
    <section className="pr-setup" aria-label="Create an assessment">
      <div className="pr-pair">
        <div>
          <h3>Document</h3>
          <DocumentSelector
            docs={docs}
            selected={doc}
            onSelect={(d) => select(d.id)}
          />
        </div>
        <div>
          <label htmlFor="pr-count">Questions</label>
          <div className="pr-count">
            <button
              aria-label="Fewer questions"
              disabled={n <= 1}
              onClick={() => setCount(String(Math.max(1, Math.floor(n) - 1)))}
            >
              <Minus size={15} />
            </button>
            <input
              id="pr-count"
              type="number"
              min={1}
              max={20}
              value={count}
              aria-invalid={!valid}
              onChange={(e) => setCount(e.target.value)}
            />
            <button
              aria-label="More questions"
              disabled={n >= 20}
              onClick={() => setCount(String(Math.min(20, Math.floor(n) + 1)))}
            >
              <Plus size={15} />
            </button>
          </div>
        </div>
      </div>
      {!valid && <p role="alert">Enter a whole number from 1 to 20.</p>}
      <h3>What would you like to practice?</h3>
      <div className="pr-modes">
        {modes.map(([key, Icon, color, hint]) => (
          <button
            key={key}
            aria-pressed={type === key}
            onClick={() => {
              setType(key);
              gen.reset();
            }}
          >
            <span className={"pr-icon " + color}>
              <Icon size={18} />
            </span>
            <strong>{labels[key]}</strong>
            <small>{hint}</small>
            {type === key && <Check className="pr-check" size={16} />}
          </button>
        ))}
      </div>
      {type === "section" && (
        <div className="pr-fields">
          {sections.isPending ? (
            <Loading>Loading outline…</Loading>
          ) : sections.isError ? (
            <Problem
              error={sections.error}
              retry={() => void sections.refetch()}
            />
          ) : options.length ? (
            <select
              aria-label="Document outline"
              value={selection}
              onChange={(e) => {
                setSelection(e.target.value);
                setText("");
                gen.reset();
              }}
            >
              <option value="">Choose a chapter or topic</option>
              {options.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.path.join(" › ") || s.title}
                  {s.pageNumbers.length
                    ? " · p. " + s.pageNumbers.join(", ")
                    : ""}
                </option>
              ))}
            </select>
          ) : (
            <p>No verified headings found. Try another source.</p>
          )}
          <input
            aria-label="Chapter or topic request"
            maxLength={500}
            value={text}
            placeholder="Or type a request, like “Test me on Chapter 2”"
            onChange={(e) => {
              setText(e.target.value);
              setSelection("");
              gen.reset();
            }}
          />
        </div>
      )}
      {type === "conversation" && (
        <div className="pr-fields">
          {conversations.isPending ? (
            <Loading>Loading conversations…</Loading>
          ) : conversations.isError ? (
            <Problem
              error={conversations.error}
              retry={() => void conversations.refetch()}
            />
          ) : chats.length ? (
            <select
              aria-label="Learn conversation"
              value={chat}
              onChange={(e) => {
                setChat(e.target.value);
                gen.reset();
              }}
            >
              <option value="">Choose a conversation</option>
              {chats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          ) : (
            <p>No conversations for this document yet.</p>
          )}
          <small>
            Use a chat with cited answers from the current document version.{" "}
            <Link to={"/learn/chat/" + doc.id}>Start a new chat</Link>
          </small>
        </div>
      )}
      <Problem error={gen.error} />
      {gen.historyError && (
        <Problem error={gen.historyError} retry={gen.refresh} />
      )}
      {gen.error && (
        <p>
          Check <Link to="/practice/history">Past Assessments</Link> for a saved
          test before trying again.
        </p>
      )}
      <Button
        className="pr-primary"
        disabled={!canGenerate}
        onClick={() => {
          client.setQueryData<Attempt>(setupKey, {
            doc: doc.id,
            type,
            selection,
            text,
            chat,
            count,
          });
          gen.start({ source, count: n });
        }}
      >
        Create New Test <ArrowRight size={16} />
      </Button>
    </section>
  );
}
