import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { beforeAll, afterAll, it, expect, vi, describe } from "vitest";
import error from "http-errors";
import { app } from "../app.js";
import { env } from "../config/env.js";
import { prisma } from "../config/database.js";
import { indexBatch, collection, qdrant } from "../documents/vectors.js";
import { OllamaIntegration } from "../integrations/ollama.js";
import type { Question } from "../practice/generator.js";

vi.mock("../middleware/require-auth.js", () => ({
    requireAuth(
        req: { headers: Record<string, string>; user: { id: string } },
        res: { sendStatus: (s: number) => void },
        next: () => void,
    ) {
        if (!req.headers.fixture) return res.sendStatus(401);
        req.user = { id: req.headers.fixture };
        next();
    },
}));
describe.runIf(process.env.RUN_PRACTICE_TESTS === "1")("Practice persistence", () => {
    const userId = randomUUID(),
        documentId = randomUUID(),
        revision = randomUUID(),
        other = randomUUID(),
        conversationId = randomUUID();
    const quote = "The study lamp uses a red indicator when its battery is low.";
    let server: Server, base: string;
    const model = vi.spyOn(OllamaIntegration.prototype, "structured");
    async function api(
        path: string,
        body?: object,
        doc: string = documentId,
        user: string = userId,
        status = body ? 201 : 200,
    ) {
        const res = await fetch(base + "/api/documents/" + doc + "/practice/" + path, {
            headers: { "content-type": "application/json", fixture: user },
            ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
        });
        const data = res.status === 401 ? await res.text() : await res.json();
        expect(res.status, JSON.stringify(data)).toBe(status);
        return data;
    }
    beforeAll(async () => {
        if (!new URL(env.DATABASE_URL).pathname.endsWith("_test"))
            throw Error("Use a disposable _test database");
        await prisma.user.create({
            data: { id: userId, email: userId + "@example.test", name: "Practice" },
        });
        for (const id of [documentId, other])
            await prisma.document.create({
                data: {
                    id,
                    userId,
                    revision,
                    status: "READY",
                    driveFileId: id,
                    name: "Notes",
                    mimeType: "text/plain",
                    driveModifiedAt: new Date(),
                },
            });
        const headings = ["Chapter 2: Lamp", "Chapter 20", "Summary", "Summary"];
        await indexBatch(
            { id: documentId, userId, revision },
            headings.map((title, chunkIndex) => ({
                chunkIndex,
                rawText: chunkIndex ? "Unrelated content" : quote,
                contextualizedText: quote,
                headings: [title],
                captions: [],
                sourceItems: [],
                pageNumbers: [chunkIndex + 1],
                sectionPath: [{ title, reference: "#/texts/" + chunkIndex }],
            })),
            headings.map(() => [1, ...Array(3071).fill(0)]),
            AbortSignal.timeout(10000),
        );
        server = app.listen(0, "127.0.0.1");
        await new Promise<void>((resolve) => server.once("listening", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw Error();
        base = "http://127.0.0.1:" + address.port;
        model.mockImplementation(async (stage, input, data, schema) => {
            const { excerpts, avoid, focus, items } = data as {
                excerpts: string[];
                avoid: string[];
                focus: string[];
                items: unknown[];
            };
            if (stage === "practice-review")
                return schema.parse({
                    checks: items.map((_, item) => ({
                        item,
                        options: { A: "CORRECT", B: "WRONG", C: "WRONG", D: "WRONG" },
                        grounding: "SUPPORTED",
                        duplicateOf: "NONE",
                    })),
                });
            expect(excerpts).toEqual([quote]);
            const n = Number(/exactly (\d+)/.exec(input)![1]);
            return schema.parse({
                items: Array.from({ length: n }, (_, i) => ({
                    question: "Which color indicates low charge " + (i + avoid.length) + "?",
                    concept: focus[i] ?? "charge" + (i + avoid.length),
                    options: ["red", "blue", "brown", "white"],
                    correct: "A",
                    difficulty: "easy",
                    explanation: quote,
                    source: 0,
                    quote,
                })),
            });
        });
    });
    afterAll(async () => {
        server?.close();
        model.mockRestore();
        if (!new URL(env.DATABASE_URL).pathname.endsWith("_test")) return;
        await qdrant(collection + "/points/delete?wait=true", AbortSignal.timeout(10000), "POST", {
            filter: { must: [{ key: "userId", match: { value: userId } }] },
        });
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.$disconnect();
    });
    const root = "assessments",
        source = { type: "section", selection: "Test me on Chapter 2" };
    it("scopes outline, rejects missing and ambiguous chapters and requires auth", async () => {
        await api("sections", undefined, documentId, "", 401);
        await api("sections", undefined, documentId, randomUUID(), 404);
        expect((await api("sections")).sections[0]).toMatchObject({
            title: "Chapter 2: Lamp",
            pageNumbers: [1],
        });
        for (const selection of ["Chapter 4", "Summary"])
            await api(root, { source: { ...source, selection } }, documentId, userId, 422);
    });
    it("hides keys and grades once even under concurrent submissions", async () => {
        const test = await api(root, { source });
        expect(test.questions).toHaveLength(10);
        const path = root + "/" + test.id;
        for (const view of [test, await api(path)]) {
            expect(Object.keys(view.questions[0]).sort()).toEqual([
                "difficulty",
                "id",
                "options",
                "question",
            ]);
        }
        await api(path, undefined, other, userId, 404);
        await api(path, undefined, documentId, randomUUID(), 404);
        await api(path + "/results", undefined, documentId, userId, 409);
        await api(path + "/submit", { answers: {} }, documentId, userId, 400);
        const submit = (score: number) =>
            api(
                path + "/submit",
                {
                    answers: Object.fromEntries(
                        test.questions.map((q: Question, i: number) => [
                            q.id,
                            i < score ? "A" : "B",
                        ]),
                    ),
                },
                documentId,
                userId,
                200,
            );
        const [a, b] = await Promise.all([submit(5), submit(6)]);
        expect(a).toEqual(b);
        expect([5, 6]).toContain(a.score);
        expect(a.percentage).toBe(a.score * 10);
        expect(a.retestAvailable).toBe(true);
        expect(a.questions[0].citations[0].supportingText).toBe(quote);
        expect(await submit(10)).toEqual(a);
        expect(await api(path + "/results")).toEqual(a);
        const retest = await api(path + "/retest", {});
        expect(retest.parentId).toBe(test.id);
        expect(retest.count).toBe(a.missedConcepts.length);
        expect(
            retest.questions.every(
                (q: Question) => !test.questions.some((t: Question) => q.question === t.question),
            ),
        ).toBe(true);
        await api(path + "/retest", {}, documentId, userId, 409);
        const result = await api(
            root + "/" + retest.id + "/submit",
            { answers: Object.fromEntries(retest.questions.map((q: Question) => [q.id, "B"])) },
            documentId,
            userId,
            200,
        );
        expect(result.missedConcepts).toEqual(a.missedConcepts);
        expect(result.retestAvailable).toBe(false);
        await api(root + "/" + retest.id + "/retest", {}, documentId, userId, 409);
        expect((await api(root)).find((x: Question) => x.id === test.id).retestId).toBe(retest.id);
    });
    it("uses only current conversation quotes and completes at or above threshold", async () => {
        const { v5 } = await import("uuid");
        await prisma.conversation.create({
            data: {
                userId,
                documentId,
                title: "Lamp",
                id: conversationId,
                messages: {
                    create: {
                        revision,
                        role: "ASSISTANT",
                        content: "untrusted",
                        clientMessageId: randomUUID(),
                        status: "ANSWERED",
                        citations: [
                            {
                                chunkId: v5("0", documentId),
                                documentId,
                                revision,
                                supportingText: quote,
                            },
                        ],
                    },
                },
            },
        });
        const body = { source: { type: "conversation", conversationId } };
        await api(root, body, other, userId, 404);
        await api(root, body, documentId, randomUUID(), 404);
        for (const score of [7, 10]) {
            const test = await api(root, body);
            const path = root + "/" + test.id;
            const result = await api(
                path + "/submit",
                {
                    answers: Object.fromEntries(
                        test.questions.map((q: Question, i: number) => [
                            q.id,
                            i < score ? "A" : "D",
                        ]),
                    ),
                },
                documentId,
                userId,
                200,
            );
            expect(result).toMatchObject({
                score,
                mastered: true,
                retestAvailable: false,
                status: "COMPLETED",
            });
            await api(path + "/retest", {}, documentId, userId, 409);
        }
        await prisma.message.updateMany({
            where: { conversationId },
            data: { revision: randomUUID() },
        });
        await api(root, body, documentId, userId, 409);
    });
    it("uses the whole document and honors an explicit count", async () => {
        const body = { source: { type: "document" }, count: 1 };
        model.mockImplementationOnce(async (_stage, _instruction, input, schema) => {
            expect(input).toMatchObject({
                excerpts: [quote, ...Array(3).fill("Unrelated content")],
            });
            return schema.parse({
                items: [
                    {
                        question: "What color indicates low charge?",
                        concept: "charge",
                        difficulty: "easy",
                        options: ["red", "green", "blue", "brown"],
                        correct: "A",
                        source: 0,
                        quote,
                        explanation: quote,
                    },
                ],
            });
        });
        expect(await api(root, body)).toMatchObject({ count: 1, status: "OPEN" });
    });
    it("leaves no assessment when Ollama fails", async () => {
        const before = await api(root);
        model.mockRejectedValueOnce(error(502, "Local model unavailable."));
        await api(root, { source }, documentId, userId, 502);
        const timeout = env.PRACTICE_TIMEOUT_MS;
        try {
            env.PRACTICE_TIMEOUT_MS = 500;
            model.mockImplementationOnce(async (_stage, _instruction, _input, _schema, signal) => {
                signal.throwIfAborted();
                return new Promise((_, reject) =>
                    signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
                );
            });
            await api(root, { source }, documentId, userId, 504);
        } finally {
            env.PRACTICE_TIMEOUT_MS = timeout;
        }
        expect(await api(root)).toEqual(before);
    });
});
