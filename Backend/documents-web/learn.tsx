import { useEffect, useRef, useState } from "react";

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
    const pending = useRef<{ conversationId: string; text: string; id: string } | null>(null);
    const root = documentId + "/conversations";
    const messagePath = root + "/" + conversationId + "/messages";
    const revision = documents.find(({ id }) => id === documentId)?.revision;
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
        pending.current = request;
        setBusy(true);
        setError("");
        try {
            const result = await learnApi<{ messages: Message[] }>(messagePath, undefined, {
                clientMessageId: request.id,
                question: text,
            });
            setMessages((current) => [
                ...current,
                ...result.messages.filter((item) => !current.some(({ id }) => id === item.id)),
            ]);
            setQuestion("");
            pending.current = null;
        } catch (error) {
            setError((error as Error).message);
        } finally {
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
                                <strong>{message.role === "USER" ? "You" : "Learn"}</strong>
                                <p>{message.content}</p>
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
