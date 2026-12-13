import type { Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import error from "http-errors";
import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../config/auth.js";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";
import type { Evidence } from "../learn/contracts.js";
import { failureCode, GeminiLive, type Packet, type Turn } from "./gemini.js";
import { lifetime, RecallService, type Owner } from "./service.js";

const lookup = z.strictObject({ query: z.string().trim().min(2).max(120) });
const control = z.strictObject({ type: z.enum(["mute", "stop"]) });
const route = /^\/api\/documents\/([^/]+)\/recall\/([^/]+)\/live$/;
export class RecallSocket {
    private sockets = new WebSocketServer({
        noServer: true,
        maxPayload: 8192,
        perMessageDeflate: false,
    });
    constructor(
        private service: RecallService,
        private live = new GeminiLive(),
    ) {}
    private sweep?: NodeJS.Timeout;
    private active = new Set<Promise<void>>();
    private track(task: Promise<void>) {
        this.active.add(task);
        void task.then(
            () => this.active.delete(task),
            () => {
                this.active.delete(task);
                logger.error("Recall connection task failed", { module: "recall" });
            },
        );
    }
    attach(server: Server) {
        this.sweep = setInterval(
            () =>
                void this.service
                    .sweep()
                    .catch(() => logger.error("Recall cleanup failed", { module: "recall" })),
            30000,
        ).unref();
        server.on("upgrade", async (req, socket, head) => {
            const reject = (status: number) =>
                socket.end("HTTP/1.1 " + status + " Rejected\r\nConnection: close\r\n\r\n");
            socket.on("error", () => socket.destroy());
            if (this.sockets.clients.size >= 32) return reject(503);
            const match = route.exec(req.url ?? "");
            if (
                !match ||
                !z.uuid().safeParse(match[1]).success ||
                !z.uuid().safeParse(match[2]).success
            )
                return reject(404);
            if (req.headers.origin !== new URL(env.CLIENT_URL).origin) return reject(403);
            try {
                const session = await auth.api.getSession({
                    headers: fromNodeHeaders(req.headers),
                });
                if (!session) return reject(401);
                if (this.sockets.clients.size >= 32) return reject(503);
                this.sockets.handleUpgrade(req, socket, head, (ws) => {
                    ws.on("error", () => ws.terminate());
                    this.track(
                        this.start(ws, { documentId: match[1], userId: session.user.id }, match[2]),
                    );
                });
            } catch {
                reject(500);
            }
        });
    }
    async close() {
        clearInterval(this.sweep);
        for (const ws of this.sockets.clients) ws.terminate();
        await new Promise<void>((resolve) => this.sockets.close(() => resolve()));
        await Promise.race([
            Promise.allSettled(this.active),
            new Promise((resolve) => setTimeout(resolve, 5000).unref()),
        ]);
    }
    private async start(ws: WebSocket, owner: Owner, id: string) {
        const log = logger.child({ module: "recall", sessionId: id });
        const started = performance.now();
        const send = (event: object) => {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(event));
        };
        let claim;
        try {
            claim = await this.service.claim(owner, id);
        } catch (e) {
            const status = error.isHttpError(e) ? e.status : 500;
            log.warn("Recall socket rejected", { status });
            send({
                type: "error",
                code:
                    status === 410
                        ? "expired"
                        : status === 409
                          ? "conflict"
                          : status === 404
                            ? "missing"
                            : "provider",
            });
            ws.close();
            return;
        }
        const { session, lease } = claim;
        const turns = session.turns as unknown as Turn[];
        const sources = session.evidence as unknown as Evidence[];
        const lookups = new Map<string, AbortController>();
        let searches = 0;
        const pending: Partial<Record<Turn["role"], number>> = {};
        let incomplete = session.incomplete,
            closed = false,
            ready = false,
            stopping = false,
            alive = true;
        let provider: Packet | undefined;
        let save = Promise.resolve();
        let drain: NodeJS.Timeout | undefined;
        let firstAudio = 0;
        let heardStudent = false,
            receivedAudio = false;
        let muted = false;
        const checkpoint = (release = false) => {
            const snapshot = turns.map((t) => ({ ...t }));
            const partial = incomplete || snapshot.some((t) => t.partial);
            save = (release ? save.catch(() => undefined) : save).then(() =>
                this.service.checkpoint(id, lease, snapshot, partial, release, session.revision),
            );
            return save;
        };
        const finalize = async (code?: string) => {
            if (closed) return;
            closed = true;
            for (const controller of lookups.values()) controller.abort();
            if (code && receivedAudio) incomplete = true;
            clearInterval(heartbeat);
            clearTimeout(expiry);
            clearTimeout(openTimeout);
            clearTimeout(drain);
            try {
                provider?.close();
            } catch {
                /* Already disconnected */
            }
            if (code) send({ type: "error", code });
            try {
                await checkpoint(true);
                if (!code) send({ type: "stopped" });
            } catch {
                log.error("Recall checkpoint failed");
                send({ type: "error", code: "storage" });
            }
            log.info("Recall socket closed", {
                code: code ?? "stopped",
                durationMs: performance.now() - started,
                turnCount: turns.length,
            });
            ws.close();
        };
        const finish = (code?: string) => {
            if (!closed) this.track(finalize(code));
        };
        const heartbeat = setInterval(() => {
            if (!alive) {
                ws.terminate();
                return;
            }
            alive = false;
            ws.ping();
            void checkpoint().catch(() => finish("storage"));
        }, 10000);
        const expiry = setTimeout(
            () => void finish("expired"),
            Math.max(1, lifetime - (Date.now() - session.startedAt.getTime())),
        );
        const openTimeout = setTimeout(() => void finish("provider"), 20000);
        ws.on("pong", () => {
            alive = true;
        });
        ws.on("close", () => void finish("disconnect"));
        if (ws.readyState !== WebSocket.OPEN) {
            finish("disconnect");
            return;
        }
        const update = (role: Turn["role"], text: string, done = false) => {
            let i = pending[role];
            if (i === undefined) {
                if (!text.trim()) return;
                log.info(role === "student" ? "Recall student speaking" : "Recall AI responding");
                i =
                    turns.push({
                        role,
                        text: "",
                        partial: true,
                        timestamp: new Date().toISOString(),
                    }) - 1;
                pending[role] = i;
            }
            turns[i].text += text;
            turns[i].partial = !done;
            if (done) delete pending[role];
            send({ type: "turn", index: i, turn: turns[i] });
        };
        let bytes = 0,
            windowStart = Date.now();
        ws.on("message", (data, binary) => {
            if (closed || stopping) return;
            try {
                if (binary) {
                    if (
                        !ready ||
                        !provider ||
                        !Buffer.isBuffer(data) ||
                        data.length % 2 ||
                        !data.length
                    )
                        return void finish("protocol");
                    if (Date.now() - windowStart > 1000) {
                        windowStart = Date.now();
                        bytes = 0;
                    }
                    bytes += data.length;
                    if (bytes > 96000) return void finish("protocol");
                    receivedAudio = true;
                    muted = false;
                    provider.audio(data);
                    return;
                }
                const { type } = control.parse(JSON.parse(data.toString()));
                if (type === "mute") {
                    if (!muted) provider?.pause();
                    muted = true;
                    return;
                }
                stopping = true;
                provider?.pause();
                drain = setTimeout(() => void finish(), 1200);
            } catch (e) {
                void finish(
                    e instanceof z.ZodError || e instanceof SyntaxError ? "protocol" : "provider",
                );
            }
        });
        const search = async (call: { id?: string; name?: string; args?: unknown }) => {
            if (call.name !== "lookup" || !provider) return void finish("provider");
            const key = call.id ?? "";
            const input = lookup.safeParse(call.args);
            const controller = new AbortController();
            let excerpt: string | null = null;
            if (input.success && searches < 3 && !lookups.size && !stopping) {
                searches++;
                lookups.set(key, controller);
                try {
                    excerpt = await this.service.lookup(
                        session,
                        lease,
                        sources,
                        input.data.query,
                        AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
                    );
                } catch {
                    log.warn("Recall evidence lookup unavailable");
                } finally {
                    lookups.delete(key);
                }
            }
            if (!closed && !controller.signal.aborted) provider.respond(call.id, excerpt);
        };
        const announce = () => {
            if (ready && provider && !closed) {
                clearTimeout(openTimeout);
                send({ type: "ready", turns });
                log.info("Recall Live ready", { durationMs: performance.now() - started });
            }
        };
        try {
            provider = await this.live.connect(session.topic, sources, turns, {
                failure: (code) => void finish(code),
                message: (m) => {
                    if (closed) return;
                    if (m.goAway) return void finish("reconnect");
                    if (m.setupComplete) {
                        ready = true;
                        announce();
                    }
                    for (const key of m.toolCallCancellation?.ids ?? []) lookups.get(key)?.abort();
                    for (const call of m.toolCall?.functionCalls ?? [])
                        void search(call).catch(() => finish("provider"));
                    const c = m.serverContent;
                    if (!c) return;
                    if (c.interrupted) {
                        for (const controller of lookups.values()) controller.abort();
                        if (pending.ai !== undefined) {
                            incomplete = true;
                            delete pending.ai;
                        }
                        send({ type: "interrupted" });
                        log.info("Recall interrupted");
                    }
                    if (c.inputTranscription) {
                        if (c.inputTranscription.text?.trim()) heardStudent = true;
                        update(
                            "student",
                            c.inputTranscription.text ?? "",
                            c.inputTranscription.finished,
                        );
                        if (c.inputTranscription.finished) send({ type: "thinking" });
                    }
                    if (c.outputTranscription && !c.interrupted)
                        update(
                            "ai",
                            c.outputTranscription.text ?? "",
                            c.outputTranscription.finished,
                        );
                    if (!c.interrupted && !stopping)
                        for (const p of c.modelTurn?.parts ?? []) {
                            if (
                                p.inlineData?.data &&
                                p.inlineData.mimeType?.startsWith("audio/pcm") &&
                                ws.readyState === WebSocket.OPEN
                            ) {
                                if (ws.bufferedAmount > 256000) return void finish("slow");
                                if (!firstAudio) {
                                    firstAudio = performance.now();
                                    log.info("Recall first audio", {
                                        durationMs: firstAudio - started,
                                    });
                                }
                                ws.send(Buffer.from(p.inlineData.data, "base64"));
                            }
                        }
                    if (c.turnComplete) {
                        if (receivedAudio && !heardStudent) incomplete = true;
                        heardStudent = false;
                        receivedAudio = false;
                        update("student", "", true);
                        update("ai", "", true);
                        send({ type: "listening" });
                        void checkpoint().catch(() => finish("storage"));
                        if (stopping) void finish();
                    }
                },
            });
            if (closed) provider.close();
            else announce();
        } catch (e) {
            finish(failureCode(String(e)));
        }
    }
}
