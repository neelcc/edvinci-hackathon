import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { WebSocket } from "ws";
import { beforeAll, afterAll, it, expect, vi, describe } from "vitest";
import { app } from "../app.js";
import { env } from "../config/env.js";
import { prisma } from "../config/database.js";
import { RecallSocket } from "../recall/socket.js";
import { recall } from "../recall/routes.js";
import { GeminiLive, type Events } from "../recall/gemini.js";
import { RecallEvaluator } from "../recall/evaluation.js";
import { OllamaIntegration } from "../integrations/ollama.js";
import { RetrievalService } from "../learn/retrieval.service.js";

vi.mock("../config/auth.js", () => ({
    auth: {
        api: {
            getSession: async ({ headers }: { headers: Headers }) =>
                headers.get("fixture") ? { user: { id: headers.get("fixture") } } : null,
        },
    },
}));
const quote = "Binary search discards half of a sorted array.";
const documentId = randomUUID(),
    userId = randomUUID(),
    revision = randomUUID(),
    chunkId = randomUUID();
const chunk = {
    chunkId,
    userId,
    documentId,
    revision,
    chunkIndex: 0,
    rawText: quote,
    contextualizedText: quote,
    sourceItems: [],
    headings: ["Search"],
    pageNumbers: [3],
    sectionPath: [{ title: "Search", reference: "#/texts/1" }],
};
const sectionId = documentId + ":" + revision + ":#/texts/1";
const response = {
    findings: [
        {
            concept: "Halving",
            kind: "correct",
            studentQuote: "discards half",
            source: 0,
            quote,
            note: "You described halving.",
        },
    ],
    clarity: "Clear",
    revisionTopics: ["Ordering"],
};
it("rejects invented statements and never grades missing or partial speech", async () => {
    const model = new OllamaIntegration(),
        spy = vi.spyOn(model, "structured").mockResolvedValue(response);
    const evaluator = new RecallEvaluator(model);
    expect(
        await evaluator.evaluate(
            "Search",
            [],
            [{ role: "student", text: "unfinished", partial: true }],
        ),
    ).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    await expect(
        evaluator.evaluate(
            "Search",
            [{ ...chunk, evidenceId: chunkId, score: 1, excerpt: quote }],
            [{ role: "student", text: "It sorts the array", partial: false }],
        ),
    ).rejects.toMatchObject({ status: 502 });
});
it("retries implicit credit and excludes unsupported concepts from both score and revision advice", async () => {
    const model = new OllamaIntegration();
    const claim = response.findings[0];
    const ordering = "Sorted order determines which half to discard.";
    const spy = vi
        .spyOn(model, "structured")
        .mockResolvedValueOnce({ findings: [{ ...claim, studentQuote: "" }] })
        .mockResolvedValueOnce({
            findings: [
                claim,
                {
                    ...claim,
                    studentQuote: "",
                    concept: "Time complexity",
                    source: 1,
                    kind: "missing",
                },
                { ...claim, studentQuote: "", concept: "Sorted order", source: 2, kind: "missing" },
            ],
        })
        .mockResolvedValueOnce({
            checks: [
                { anchor: quote, classification: "correct" },
                { anchor: "NONE", classification: "reject" },
                { anchor: ordering, classification: "missing" },
            ],
            clarity: "Clear",
        });
    const result = await new RecallEvaluator(model).evaluate(
        "Search",
        [
            {
                ...chunk,
                evidenceId: chunkId,
                score: 1,
                excerpt: quote + " The algorithm compares the middle element. " + ordering,
            },
        ],
        [{ role: "student", text: "It discards half.", partial: false }],
    );
    expect(result).toMatchObject({ score: 1, total: 2, revisionTopics: ["Sorted order"] });
    expect(spy).toHaveBeenCalledTimes(3);
});
it.runIf(process.env.RUN_RECALL_OLLAMA === "1")(
    "verifies local feedback on a synthetic explanation",
    async () => {
        const result = await new RecallEvaluator().evaluate(
            "Search",
            [{ ...chunk, evidenceId: chunkId, score: 1, excerpt: quote }],
            [{ role: "student", text: quote, partial: false }],
        );
        expect(result).toMatchObject({
            score: 1,
            total: 1,
            findings: [{ kind: "correct", citations: [{ supportingText: quote }] }],
        });
    },
    100000,
);
describe.runIf(process.env.RUN_RECALL_TESTS === "1")("Recall HTTP and voice", () => {
    let server: Server, base: string, sockets: RecallSocket, events: Events;
    const audio = vi.fn(),
        respond = vi.fn(),
        closed = vi.fn(),
        live = new GeminiLive();
    const api = (path = "", body?: object, fixture: string = userId) =>
        fetch(base + path, {
            headers: { fixture, "content-type": "application/json" },
            ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
        });
    const voice = (id: string, fixture: string = userId, origin = new URL(env.CLIENT_URL).origin) =>
        new WebSocket(base.replace("http", "ws") + "/" + id + "/live", {
            origin,
            headers: { fixture },
        });
    beforeAll(async () => {
        if (!new URL(env.DATABASE_URL).pathname.endsWith("_test")) throw Error("Use _test");
        env.GOOGLE_API_KEY = "fixture";
        await prisma.user.create({
            data: { id: userId, name: "Recall", email: userId + "@example.test" },
        });
        await prisma.document.create({
            data: {
                id: documentId,
                userId,
                revision,
                status: "READY",
                driveFileId: documentId,
                name: "Notes",
                mimeType: "text/plain",
                driveModifiedAt: new Date(),
            },
        });
        vi.spyOn(RetrievalService.prototype, "ordered").mockResolvedValue([chunk]);
        vi.spyOn(OllamaIntegration.prototype, "structured").mockImplementation(async (stage) =>
            stage === "recall-review"
                ? {
                      checks: [{ anchor: quote, classification: "correct" }],
                      clarity: "Clear",
                  }
                : response,
        );
        vi.spyOn(live, "connect").mockImplementation(async (_topic, sources, _turns, callbacks) => {
            expect(sources[0].excerpt).toBe(quote);
            events = callbacks;
            events.message({ setupComplete: {} } as never);
            return { audio, respond, pause: vi.fn(), close: closed };
        });
        server = app.listen(0, "127.0.0.1");
        sockets = new RecallSocket(recall, live);
        sockets.attach(server);
        await once(server, "listening");
        const address = server.address();
        if (!address || typeof address === "string") throw Error();
        base = "http://127.0.0.1:" + address.port + "/api/documents/" + documentId + "/recall";
    });
    afterAll(async () => {
        await sockets?.close();
        server?.close();
        vi.restoreAllMocks();
        if (new URL(env.DATABASE_URL).pathname.endsWith("_test"))
            await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.$disconnect();
    });
    it("authenticates HTTP and WebSocket origin and rejects nonexistent headings", async () => {
        expect((await api("", undefined, "")).status).toBe(401);
        const invalid = await api("", { sectionId: "Chapter 88", clientId: randomUUID() });
        expect(invalid.status).toBe(422);
        expect((await invalid.json()).errors[0].msg).toContain(sectionId);
        expect((await api("", { sectionId, clientId: randomUUID() }, randomUUID())).status).toBe(
            404,
        );
        expect((await api("", { sectionId, clientId: "invalid" })).status).toBe(400);
        expect((await api("", undefined, randomUUID())).status).toBe(404);
        for (const status of [401, 403]) {
            const ws =
                status === 401
                    ? voice(randomUUID(), "")
                    : voice(randomUUID(), userId, "https://wrong.test");
            const [, res] = await new Promise<[unknown, { statusCode?: number }]>((resolve) =>
                ws.once("unexpected-response", (req, res) => {
                    res.resume();
                    resolve([req, res]);
                }),
            );
            expect(res.statusCode).toBe(status);
        }
    });
    it("deduplicates creates, relays PCM, interrupts, resumes and ends once with grounded feedback", async () => {
        const body = { clientId: randomUUID(), sectionId };
        const row = await (await api("", body)).json();
        expect((await (await api("", body)).json()).id).toBe(row.id);
        expect(row.evidence).toBeUndefined();
        const ws = voice(row.id);
        expect(JSON.parse(String((await once(ws, "message"))[0])).type).toBe("ready");
        ws.send(Buffer.alloc(1600));
        await vi.waitFor(() => expect(audio).toHaveBeenCalledOnce());
        const messages: string[] = [];
        ws.on("message", (data, binary) =>
            messages.push(binary ? "audio" : JSON.parse(String(data)).type),
        );
        events.message({
            serverContent: {
                inputTranscription: { text: "It discards half", finished: true },
                modelTurn: {
                    parts: [{ inlineData: { data: "AAAAAA==", mimeType: "audio/pcm;rate=24000" } }],
                },
                outputTranscription: { text: "Why" },
            },
        } as never);
        events.message({ serverContent: { interrupted: true } } as never);
        await vi.waitFor(() => expect(messages).toContain("interrupted"));
        expect(messages).toContain("audio");
        ws.close();
        await once(ws, "close");
        await vi.waitFor(async () =>
            expect((await (await api("/" + row.id)).json()).status).toBe("PAUSED"),
        );
        const again = voice(row.id);
        const ready = JSON.parse(String((await once(again, "message"))[0]));
        expect(Date.parse(ready.turns[0].timestamp)).toBeGreaterThan(0);
        expect(ready.turns[0].text).toBe("It discards half");
        expect(ready.turns[1].partial).toBe(true);
        again.send(JSON.stringify({ type: "stop" }));
        expect(JSON.parse(String((await once(again, "message"))[0])).type).toBe("stopped");
        for (let i = 0; i < 2; i++) {
            const result = await (await api("/" + row.id + "/end", {})).json();
            expect(result.status).toBe("COMPLETED");
            expect(result.incomplete).toBe(true);
            expect(result.feedback.score).toBe(1);
            expect(result.feedback.findings[0].citations[0].supportingText).toBe(quote);
        }
        expect(OllamaIntegration.prototype.structured).toHaveBeenCalledTimes(2);
        expect(RetrievalService.prototype.ordered).toHaveBeenCalledOnce();
    });
    it("blocks other users, parallel connections, changed revisions and expired sessions", async () => {
        const row = await (await api("", { clientId: randomUUID(), sectionId })).json();
        expect((await api("/" + row.id, undefined, randomUUID())).status).toBe(404);
        const ws = voice(row.id);
        await once(ws, "message");
        const other = await (await api("", { clientId: randomUUID(), sectionId })).json();
        const parallel = voice(other.id);
        expect(JSON.parse(String((await once(parallel, "message"))[0])).code).toBe("conflict");
        const denied = voice(row.id, randomUUID());
        expect(JSON.parse(String((await once(denied, "message"))[0])).code).toBe("missing");
        const duplicate = voice(row.id);
        expect(JSON.parse(String((await once(duplicate, "message"))[0])).code).toBe("conflict");
        expect((await api("/" + row.id + "/end", {})).status).toBe(409);
        ws.close();
        await once(ws, "close");
        await vi.waitFor(async () =>
            expect((await (await api("/" + row.id)).json()).status).toBe("PAUSED"),
        );
        await prisma.recallSession.update({
            where: { id: row.id },
            data: { revision: randomUUID() },
        });
        const stale = voice(row.id);
        expect(JSON.parse(String((await once(stale, "message"))[0])).code).toBe("conflict");
        await prisma.recallSession.update({
            where: { id: row.id },
            data: { revision, startedAt: new Date(Date.now() - 800000) },
        });
        const expired = voice(row.id);
        expect(JSON.parse(String((await once(expired, "message"))[0])).code).toBe("expired");
    });
    it("resolves title retries, scopes additional evidence, and releases on goAway", async () => {
        const body = { sectionId: "Search", clientId: randomUUID() };
        const row = await (await api("", body)).json();
        expect((await (await api("", body)).json()).id).toBe(row.id);
        const ws = voice(row.id);
        await once(ws, "message");
        const passage = "A midpoint comparison rules out one half.";
        vi.mocked(RetrievalService.prototype.ordered).mockResolvedValueOnce([
            chunk,
            {
                ...chunk,
                chunkId: randomUUID(),
                rawText: "midpoint outside section",
                sectionPath: [],
            },
            { ...chunk, chunkId: randomUUID(), rawText: passage },
        ]);
        events.message({
            toolCall: { functionCalls: [{ name: "lookup", id: "1", args: { query: "midpoint" } }] },
        } as never);
        await vi.waitFor(() => expect(respond).toHaveBeenCalledWith("1", passage));
        expect((await recall.find({ userId, documentId }, row.id)).evidence).toHaveLength(2);
        events.message({ goAway: {} } as never);
        expect(JSON.parse(String((await once(ws, "message"))[0])).code).toBe("reconnect");
        await once(ws, "close");
        expect((await recall.find({ userId, documentId }, row.id)).status).toBe("PAUSED");
    });
    it("sanitizes provider failures before setup and permits retry", async () => {
        const row = await (await api("", { clientId: randomUUID(), sectionId })).json();
        for (const [reason, code] of [
            ["429 RESOURCE_EXHAUSTED", "quota"],
            ["private upstream details", "provider"],
        ]) {
            vi.mocked(live.connect).mockRejectedValueOnce(Error(reason));
            const ws = voice(row.id);
            expect(JSON.parse(String((await once(ws, "message"))[0]))).toEqual({
                type: "error",
                code,
            });
            await once(ws, "close");
            expect((await recall.find({ userId, documentId }, row.id)).status).toBe("PAUSED");
        }
    });
    it("recovers lost leases and retires abandoned rows without losing transcript", async () => {
        const row = await (await api("", { clientId: randomUUID(), sectionId })).json();
        const { lease } = await recall.claim({ userId, documentId }, row.id);
        await recall.checkpoint(
            row.id,
            lease,
            [{ role: "student", text: "half", partial: true }],
            true,
            false,
            revision,
        );
        await prisma.recallSession.update({
            where: { id: row.id },
            data: { startedAt: new Date(Date.now() - 800000), leaseUntil: new Date(0) },
        });
        await recall.sweep();
        expect(await recall.find({ userId, documentId }, row.id)).toMatchObject({
            status: "ENDED",
            incomplete: true,
            lease: null,
            turns: [{ text: "half" }],
        });
    });
    it("preserves the checkpoint after malformed PCM and allows a failed evaluation to retry", async () => {
        const row = await (await api("", { clientId: randomUUID(), sectionId })).json();
        const ws = voice(row.id);
        await once(ws, "message");
        events.message({
            serverContent: { inputTranscription: { text: "It discards half", finished: true } },
        } as never);
        await once(ws, "message");
        ws.send(Buffer.alloc(3));
        expect(JSON.parse(String((await once(ws, "message"))[0])).code).toBe("protocol");
        await once(ws, "close");
        const end = "/" + row.id + "/end";
        expect((await api(end, { score: 1 })).status).toBe(400);
        vi.mocked(OllamaIntegration.prototype.structured)
            .mockResolvedValueOnce({ findings: [] })
            .mockResolvedValueOnce({ findings: [] });
        expect((await api(end, {})).status).toBe(502);
        expect(await (await api("/" + row.id)).json()).toMatchObject({
            status: "ENDED",
            feedback: null,
            turns: [{ text: "It discards half" }],
        });
        const retry = await (await api(end, {})).json();
        expect(retry.status).toBe("COMPLETED");
        expect(retry.feedback.score).toBe(1);
        const denied = voice(row.id);
        expect(JSON.parse(String((await once(denied, "message"))[0])).code).toBe("conflict");
    });
    it("reports quota and completes without invented feedback", async () => {
        const row = await (await api("", { clientId: randomUUID(), sectionId })).json();
        const ws = voice(row.id);
        await once(ws, "message");
        closed.mockClear();
        events.failure("quota");
        expect(JSON.parse(String((await once(ws, "message"))[0])).code).toBe("quota");
        await once(ws, "close");
        expect(closed).toHaveBeenCalledOnce();
        expect((await (await api("/" + row.id + "/end", {})).json()).feedback).toBeNull();
    });
});
