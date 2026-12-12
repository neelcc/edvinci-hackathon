import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createAuthClient } from "better-auth/react";
import "./style.css";
import { LearnPanel } from "./learn.js";

type Status = "NOT_INDEXED" | "QUEUED" | "PROCESSING" | "READY" | "FAILED";
type Document = {
    id: string;
    name: string;
    mimeType: string;
    status: Status;
    processingError: string | null;
    revision: string | null;
};
type PickerConfig = { token: string; apiKey: string; appId: string; mimeTypes: string };
type Picker = {
    DocsView: new () => { setMimeTypes(types: string): void; setMode(mode: string): void };
    PickerBuilder: new () => {
        addView(view: InstanceType<Picker["DocsView"]>): void;
        enableFeature(feature: string): void;
        setOAuthToken(token: string): void;
        setDeveloperKey(key: string): void;
        setAppId(id: string): void;
        setOrigin(origin: string): void;
        setSelectableMimeTypes(types: string): void;
        setMaxItems(max: number): void;
        setCallback(callback: (data: { action: string; docs?: { id: string }[] }) => void): void;
        build(): { setVisible(visible: boolean): void };
    };
    DocsViewMode: { LIST: string };
    Action: { PICKED: string; CANCEL: string };
    Feature: { MULTISELECT_ENABLED: string };
};

const browser = window as Window & {
    gapi?: {
        load(
            name: string,
            options: { callback(): void; onerror(): void; timeout: number; ontimeout(): void },
        ): void;
    };
    google?: { picker: Picker };
};
const auth = createAuthClient();
let loadingPicker: Promise<Picker> | undefined;

function loadPicker() {
    loadingPicker ??= new Promise<Picker>((resolve, reject) => {
        const fail = () => reject(new Error("Google Picker could not load."));
        const load = () =>
            browser.gapi?.load("picker", {
                callback: () => (browser.google?.picker ? resolve(browser.google.picker) : fail()),
                onerror: fail,
                ontimeout: fail,
                timeout: 10_000,
            });
        if (browser.gapi) return load();
        const script = document.createElement("script");
        script.src = "https://apis.google.com/js/api.js";
        script.onload = load;
        script.onerror = fail;
        document.head.append(script);
    }).catch((error) => {
        loadingPicker = undefined;
        throw error;
    });
    return loadingPicker;
}

class ApiError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
    }
}

async function api<T>(path = "", body?: object): Promise<T> {
    const response = await fetch(
        "/api/documents" + path,
        body
            ? {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(body),
              }
            : undefined,
    );
    const result = await response.json();
    if (!response.ok)
        throw new ApiError(
            response.status,
            result.errors?.[0]?.msg ?? result.message ?? "Request failed.",
        );
    return result as T;
}

const labels: Record<Status, string> = {
    NOT_INDEXED: "Not indexed",
    QUEUED: "Queued",
    PROCESSING: "Processing",
    READY: "Ready",
    FAILED: "Failed",
};
const types: Record<string, string> = {
    "application/pdf": "PDF",
    "text/plain": "Plain text",
    "text/markdown": "Markdown",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PowerPoint",
    "application/vnd.google-apps.document": "Google Docs",
    "application/vnd.google-apps.presentation": "Google Slides",
};
const eligible = (doc: Document) => doc.status === "NOT_INDEXED" || doc.status === "FAILED";

function SignIn() {
    const [error, setError] = useState("");
    return (
        <main>
            <h1>Sign in to Documents</h1>
            <form
                onSubmit={async (event) => {
                    event.preventDefault();
                    const fields = new FormData(event.currentTarget);
                    const result = await auth.signIn.email({
                        email: String(fields.get("email")),
                        password: String(fields.get("password")),
                    });
                    if (result.error) setError(result.error.message ?? "Sign-in failed.");
                }}
            >
                <label>
                    Email <input name="email" type="email" required />
                </label>
                <label>
                    Password <input name="password" type="password" required />
                </label>
                <button>Sign in</button>
            </form>
            <button
                onClick={async () => {
                    const result = await auth.signIn.social({
                        provider: "google",
                        callbackURL: "/documents/",
                    });
                    if (result.error) setError(result.error.message ?? "Google sign-in failed.");
                }}
            >
                Sign in with Google
            </button>
            {error && <p role="alert">{error}</p>}
        </main>
    );
}

function Documents() {
    const [docs, setDocs] = useState<Document[]>([]);
    const [selected, setSelected] = useState<string[]>([]);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const { data: session, isPending } = auth.useSession();
    const refresh = () => api<Document[]>().then(setDocs);
    useEffect(() => {
        if (!session?.user.id) return;
        let active = true;
        const sync = async () => {
            try {
                const current = await api<Document[]>();
                if (active) setDocs(current);
            } catch (error) {
                if (active) setError((error as Error).message);
            }
        };
        void sync();
        const timer = window.setInterval(sync, 3000);
        return () => {
            active = false;
            window.clearInterval(timer);
        };
    }, [session?.user.id]);

    if (isPending)
        return (
            <main>
                <p>Loading session…</p>
            </main>
        );
    if (!session) return <SignIn />;

    async function action(work: () => Promise<void>) {
        setBusy(true);
        setError("");
        try {
            await work();
        } catch (error) {
            setError((error as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function pick() {
        let config;
        try {
            config = await api<PickerConfig>("/picker");
        } catch (error) {
            if (!(error instanceof ApiError) || error.status !== 409) throw error;
            location.assign("/api/integrations/drive/connect");
            return;
        }
        const picker = await loadPicker();
        const view = new picker.DocsView();
        view.setMimeTypes(config.mimeTypes);
        view.setMode(picker.DocsViewMode.LIST);
        const builder = new picker.PickerBuilder();
        builder.addView(view);
        builder.enableFeature(picker.Feature.MULTISELECT_ENABLED);
        builder.setOAuthToken(config.token);
        builder.setDeveloperKey(config.apiKey);
        builder.setAppId(config.appId);
        builder.setOrigin(location.origin);
        builder.setSelectableMimeTypes(config.mimeTypes);
        builder.setMaxItems(50);
        const picked = await new Promise<string[]>((resolve) => {
            builder.setCallback(({ action, docs }) => {
                if (action === picker.Action.PICKED) resolve(docs?.map(({ id }) => id) ?? []);
                if (action === picker.Action.CANCEL) resolve([]);
            });
            builder.build().setVisible(true);
        });
        for (let index = 0; index < picked.length; index += 50) {
            await api("/import", { fileIds: picked.slice(index, index + 50) });
        }
        if (picked.length) await refresh();
    }

    async function enqueue(documentIds: string[]) {
        for (let index = 0; index < documentIds.length; index += 50) {
            await api("/enqueue", { documentIds: documentIds.slice(index, index + 50) });
        }
        setSelected((current) => current.filter((id) => !documentIds.includes(id)));
        await refresh();
    }

    const available = docs.filter(eligible).map(({ id }) => id);
    const selectedEligible = selected.filter((id) => available.includes(id));
    const all = available.length > 0 && selectedEligible.length === available.length;
    return (
        <main>
            <h1>Documents</h1>
            <div className="actions">
                <button disabled={busy} onClick={() => void action(pick)}>
                    Import from Google Drive
                </button>
                <button
                    disabled={busy || !selectedEligible.length}
                    onClick={() => void action(() => enqueue(selectedEligible))}
                >
                    Make selected ready
                    {selectedEligible.length ? " (" + selectedEligible.length + ")" : ""}
                </button>
                <a href="/api/integrations/drive/connect">Reconnect Google Drive</a>
            </div>
            {error && <p role="alert">{error}</p>}
            {docs.length ? (
                <table>
                    <thead>
                        <tr>
                            <th>
                                <input
                                    aria-label="Select all eligible documents"
                                    type="checkbox"
                                    checked={all}
                                    disabled={busy || !available.length}
                                    onChange={() => setSelected(all ? [] : available)}
                                />
                            </th>
                            <th>Document</th>
                            <th>Type</th>
                            <th>Status</th>
                            <th>Action</th>
                        </tr>
                    </thead>
                    <tbody>
                        {docs.map((doc) => (
                            <tr key={doc.id}>
                                <td>
                                    <input
                                        aria-label={"Select " + doc.name}
                                        type="checkbox"
                                        checked={eligible(doc) && selected.includes(doc.id)}
                                        disabled={busy || !eligible(doc)}
                                        onChange={() =>
                                            setSelected((current) =>
                                                current.includes(doc.id)
                                                    ? current.filter((id) => id !== doc.id)
                                                    : [...current, doc.id],
                                            )
                                        }
                                    />
                                </td>
                                <td>{doc.name}</td>
                                <td>{types[doc.mimeType] ?? doc.mimeType}</td>
                                <td>
                                    {labels[doc.status]}
                                    {doc.processingError && <small>{doc.processingError}</small>}
                                </td>
                                <td>
                                    {eligible(doc) && (
                                        <button
                                            disabled={busy}
                                            onClick={() => void action(() => enqueue([doc.id]))}
                                        >
                                            {doc.status === "FAILED" ? "Retry" : "Make ready"}
                                        </button>
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            ) : (
                <p>No documents imported yet.</p>
            )}
            <LearnPanel documents={docs.filter((doc) => doc.status === "READY")} />
        </main>
    );
}

createRoot(document.getElementById("app")!).render(<Documents />);
