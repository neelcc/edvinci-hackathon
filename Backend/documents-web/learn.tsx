import { useEffect, useRef, useState } from "react";

import Markdown from "react-markdown";
import gfm from "remark-gfm";

type Conversation = { id: string; title: string };
type Source = {
    supportingText: string;
    headings: string[];
    pageNumbers: number[];
    sourceItems: { reference: string }[];
};
type Message = {
    id: string;
    role: "USER" | "ASSISTANT";
    content: string;
    citationsStale: boolean;
    revision: string;
    citations: Source[];
    status: "ANSWERED" | "PARTIALLY_ANSWERED" | "INSUFFICIENT_EVIDENCE" | null;
};

async function learnApi<T>(path: string, signal?: AbortSignal, body?: object): Promise<T> {
    const response = await fetch("/api/documents/" + path, {
        signal,
        ...(body
            ? {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(body),
              }
            : {}),
    });
    const json = await response.json();
    if (!response.ok) {
        const message = json.errors?.[0]?.msg ?? json.message ?? "Learn Mode request failed.";
        const seconds = Number(response.headers.get("Retry-After"));
        const hint =
            seconds > 0
                ? " Try again in about " +
                  (seconds < 60 ? seconds + " seconds." : Math.ceil(seconds / 60) + " minutes.")
                : "";
        throw new Error(message + hint);
    }
    return json as T;
}

export function LearnPanel({
    documents,
}: {
    documents: { id: string; name: string; revision: string | null }[];
}) {
    const [documentId, setDocumentId] = useState("");
    const [conversations, setConversations] = useState<Conversation[]>([]);
    const [conversationId, setConversationId] = useState("");
    const [messages, setMessages] = useState<Message[]>([]);
    const [question, setQuestion] = useState("");
    const [showSources, setShowSources] = useState(false);
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [draft, setDraft] = useState("");
    const [stage, setStage] = useState("");
    const revision = documents.find(({ id }) => id === documentId)?.revision;
    const active = useRef<AbortController | null>(null);
    useEffect(() => () => active.current?.abort(), [documentId, conversationId, revision]);
    const pending = useRef<{ conversationId: string; text: string; id: string } | null>(null);
    const root = documentId + "/conversations";
    const messagePath = root + "/" + conversationId + "/messages";
    const ready = Boolean(revision);

    useEffect(() => {
        if (!documentId || !ready) return;
        const request = new AbortController();
        learnApi<Conversation[]>(root, request.signal)
            .then(setConversations)
            .catch((error: Error) => {
                if (!request.signal.aborted) setError(error.message);
            });
        return () => request.abort();
    }, [documentId, ready, root]);

    useEffect(() => {
        if (!conversationId || !ready) return;
        const request = new AbortController();
        setLoading(true);
        learnApi<{ messages: Message[] }>(messagePath, request.signal)
            .then(({ messages }) => setMessages(messages))
            .catch((error: Error) => {
                if (!request.signal.aborted) setError(error.message);
            })
            .finally(() => {
                if (!request.signal.aborted) setLoading(false);
            });
        return () => request.abort();
    }, [conversationId, ready, messagePath, revision]);

    async function create() {
        setBusy(true);
        setError("");
        try {
            const conversation = await learnApi<Conversation>(root, undefined, {
                title: "Conversation " + (conversations.length + 1),
            });
            setConversations((items) => [conversation, ...items]);
            setMessages([]);
            setQuestion("");
            setConversationId(conversation.id);
        } catch (error) {
            setError((error as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function send() {
        const text = question.trim();
        if (!text || !conversationId || loading) return;
        const request =
            pending.current?.text === text && pending.current.conversationId === conversationId
                ? pending.current
                : { text, conversationId, id: crypto.randomUUID() };
        if (active.current) return;
        const abort = new AbortController();
        active.current = abort;
        pending.current = request;
        setStage("Starting");
        setDraft("");
        setBusy(true);
        setError("");
        try {
            const result = await streamAnswer(
                messagePath,
                { clientMessageId: request.id, question: text },
                abort.signal,
                setStage,
                setDraft,
            );
            setMessages((current) => [
                ...current,
                ...result.messages.filter((item) => !current.some(({ id }) => id === item.id)),
            ]);
            setQuestion("");
            pending.current = null;
        } catch (error) {
            if (abort.signal.aborted) return;
            setError((error as Error).message);
        } finally {
            active.current = null;
            setStage("");
            setDraft("");
            setBusy(false);
        }
    }

    return (
        <section className="learn" aria-labelledby="learn-title">
            <h2 id="learn-title">Learn Mode</h2>
            {documents.length === 0 && <p>Make a document ready to start a conversation.</p>}
            {documents.length > 0 && (
                <div className="actions">
                    <label>
                        Document{" "}
                        <select
                            value={documentId}
                            disabled={busy}
                            onChange={(event) => {
                                setDocumentId(event.target.value);
                                setConversationId("");
                                setConversations([]);
                                setMessages([]);
                                setQuestion("");
                                setError("");
                                setLoading(false);
                            }}
                        >
                            <option value="">Select a ready document</option>
                            {documents.map(({ id, name }) => (
                                <option key={id} value={id}>
                                    {name}
                                </option>
                            ))}
                        </select>
                    </label>
                    <button type="button" disabled={!ready || busy} onClick={() => void create()}>
                        New conversation
                    </button>
                    {ready && (
                        <label>
                            Conversation{" "}
                            <select
                                value={conversationId}
                                disabled={busy}
                                onChange={(event) => {
                                    setConversationId(event.target.value);
                                    setMessages([]);
                                    setQuestion("");
                                    setError("");
                                    setLoading(false);
                                }}
                            >
                                <option value="">Select a conversation</option>
                                {conversations.map(({ id, title }) => (
                                    <option key={id} value={id}>
                                        {title}
                                    </option>
                                ))}
                            </select>
                        </label>
                    )}
                </div>
            )}
            {error && <p role="alert">{error}</p>}
            {ready && conversationId && (
                <>
                    <label>
                        <input
                            type="checkbox"
                            checked={showSources}
                            onChange={(event) => setShowSources(event.target.checked)}
                        />{" "}
                        Show Sources
                    </label>
                    {loading && <p role="status">Loading conversation...</p>}
                    <ol className="learn-messages" aria-live="polite">
                        {messages.map((message) => (
                            <li key={message.id}>
                                <strong>
                                    {message.role === "USER"
                                        ? "You"
                                        : message.status === "INSUFFICIENT_EVIDENCE"
                                          ? "Learn (insufficient evidence)"
                                          : "Learn (source checked)"}
                                </strong>
                                <Markdown remarkPlugins={[gfm]}>{message.content}</Markdown>
                                {message.role === "ASSISTANT" &&
                                    (message.citationsStale || message.revision !== revision) && (
                                        <small>
                                            From an older document revision. Ask again for current
                                            sources.
                                        </small>
                                    )}
                                {showSources &&
                                    message.revision === revision &&
                                    !message.citationsStale &&
                                    message.citations.length > 0 && (
                                        <ol className="learn-sources">
                                            {message.citations.map((source, index) => (
                                                <li key={index}>
                                                    <span>
                                                        {[
                                                            ...source.headings,
                                                            ...source.pageNumbers.map(
                                                                (page) => "Page " + page,
                                                            ),
                                                        ].join(" / ") ||
                                                            source.sourceItems
                                                                .map(({ reference }) => reference)
                                                                .join(", ") ||
                                                            "Document excerpt"}
                                                    </span>
                                                    <blockquote>{source.supportingText}</blockquote>
                                                </li>
                                            ))}
                                        </ol>
                                    )}
                            </li>
                        ))}
                    </ol>
                    {stage && (
                        <aside>
                            <p role="status">{stage} ? Provisional</p>
                            <Markdown remarkPlugins={[gfm]}>{draft}</Markdown>
                            <button onClick={() => active.current?.abort()}>Cancel</button>
                        </aside>
                    )}
                    <form
                        onSubmit={(event) => {
                            event.preventDefault();
                            void send();
                        }}
                    >
                        <label className="learn-question">
                            Question
                            <textarea
                                value={question}
                                required
                                maxLength={1000}
                                rows={3}
                                disabled={busy || loading}
                                onChange={(event) => setQuestion(event.target.value)}
                            />
                        </label>
                        <button disabled={busy || loading || !question.trim()}>
                            {busy ? "Checking document..." : "Ask"}
                        </button>
                    </form>
                </>
            )}
        </section>
    );
}

async function streamAnswer(
    path: string,
    body: object,
    signal: AbortSignal,
    stage: (s: string) => void,
    draft: React.Dispatch<React.SetStateAction<string>>,
) {
    const response = await fetch("/api/documents/" + path, {
        method: "POST",
        credentials: "include",
        signal,
        headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
        body: JSON.stringify(body),
    });
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.errors?.[0]?.msg ?? error.message ?? "Request failed.");
    }
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    const stages: Record<string, string> = {
        resolveQuery: "Resolving question",
        retrieve: "Searching document",
        assessEvidence: "Assessing evidence",
        generateAnswer: "Writing explanation",
        verifyGrounding: "Checking sources",
    };
    let buffer = "";
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                throw new Error("Stream interrupted. Retry this question to recover the result.");
            buffer += value;
            let newline;
            while ((newline = buffer.indexOf("\n")) >= 0) {
                const { event, data } = JSON.parse(buffer.slice(0, newline));
                buffer = buffer.slice(newline + 1);
                if (event === "progress") stage(stages[data.stage] ?? data.stage);
                if (event === "reset") draft("");
                if (event === "token") draft((current) => current + data.text);
                if (event === "error")
                    throw new Error(
                        data.message +
                            (data.retryAfter
                                ? " Retry after " + data.retryAfter + " seconds."
                                : ""),
                    );
                if (event === "final") return data as { messages: Message[]; replayed: boolean };
            }
        }
    } finally {
        await reader.cancel();
    }
}
