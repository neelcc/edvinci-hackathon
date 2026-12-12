import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { Readable } from "node:stream";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { app } from "../app.js";
import { env } from "../config/env.js";
import { prisma } from "../config/database.js";
import { chunkDocument } from "../documents/docling.js";
import { claimIngestionJob, finishIngestion, runIngestionOnce } from "../documents/worker.js";
import { googleDriveService } from "../integrations/google-drive/google.services.js";

const identity = vi.hoisted(() => ({ userId: "", sessionId: "integration-session" }));

vi.mock("../middleware/require-auth.js", () => ({
    requireAuth: (req: { user?: object; session?: object }, _res: unknown, next: () => void) => {
        req.user = { id: identity.userId };
        req.session = { id: identity.sessionId };
        next();
    },
}));

const fetchReal = globalThis.fetch;
const qdrantPoints = "/collections/document_chunks_v1/points";
const users = [randomUUID(), randomUUID()];
const fixture = "# Heading\n\nA sample document for indexing.";
const sampleMime = "text/markdown";
let server: Server;
let base: string;
let providerFault: (() => Response | undefined) | undefined;
let missingPointCount = false;
let failUpsertAfterCommit = false;
let providerCalls = 0;
let inputs: string[] = [];
let fakeTime = 0;
const realNow = Date.now;
let downloads = 0;
let qdrantUsed = false;

function doc(text = fixture) {
    return Readable.from([Buffer.from(text)]);
}

function scopedFilter() {
    return { must: [{ key: "userId", match: { value: users[0] } }] };
}

async function qdrant(path: string, body: object) {
    return fetchReal(new URL(qdrantPoints + path, env.QDRANT_URL), {
        method: "POST",
        body: JSON.stringify(body),
        headers: {
            "content-type": "application/json",
            ...(env.QDRANT_API_KEY ? { "api-key": env.QDRANT_API_KEY } : {}),
        },
    });
}

async function request(path: string, body?: object) {
    return fetchReal(
        base + path,
        body
            ? {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(body),
              }
            : { redirect: "manual" },
    );
}

let safeDatabase = false;

beforeAll(async () => {
    if (process.env.RUN_INGESTION_TESTS !== "1") return;
    if (!new URL(env.DATABASE_URL).pathname.endsWith("_test")) {
        throw new Error(
            "Run integration tests against a disposable database whose name ends in _test.",
        );
    }
    safeDatabase = true;
    await prisma.embeddingBudget.deleteMany();
    await prisma.user.createMany({
        data: users.map((id) => ({ id, name: "Ingestion fixture", email: id + "@example.test" })),
    });
    identity.userId = users[0];
    env.GOOGLE_API_KEY = "integration-fixture";
    env.GEMINI_EMBED_BATCH_SIZE = 1;
    env.GEMINI_EMBED_RPM = 600_000;
    env.GEMINI_EMBED_TPM = 60_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + fakeTime++);
    vi.spyOn(googleDriveService, "authorize").mockResolvedValue({
        drive: {
            files: {
                get: async (params: { fileId: string; alt?: string }) => {
                    if (params.alt === "media") {
                        downloads++;
                        const text =
                            params.fileId === "multibatch"
                                ? ["Alpha", "Beta", "Gamma", "Delta"]
                                      .map(
                                          (heading) =>
                                              "## " + heading + "\n\nUnique chunk for " + heading,
                                      )
                                      .join("\n\n")
                                : fixture;
                        return { data: doc(text) };
                    }
                    if (params.fileId === "denied") throw { response: { status: 404 } };
                    return {
                        data: {
                            id: params.fileId,
                            name: params.fileId + ".md",
                            mimeType: params.fileId === "unsupported" ? "image/png" : sampleMime,
                            modifiedTime: "2026-12-01T00:00:00Z",
                            size: "42",
                        },
                    };
                },
            },
        },
    } as Awaited<ReturnType<typeof googleDriveService.authorize>>);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, options?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname === "generativelanguage.googleapis.com") {
            expect(url.pathname).toContain("/gemini-embedding-001:batchEmbedContents");
            const body = JSON.parse(String(options?.body));
            providerCalls++;
            inputs.push(
                ...body.requests.map(
                    (item: { content: { parts: { text: string }[] } }) =>
                        item.content.parts[0].text,
                ),
            );
            const fault = providerFault?.();
            if (fault) return fault;
            const embeddings = body.requests.map(() => ({ values: Array(3072).fill(0.1) }));
            return Response.json({ embeddings });
        }
        if (url.origin === new URL(env.QDRANT_URL).origin) {
            qdrantUsed = true;
            if (
                failUpsertAfterCommit &&
                options?.method === "PUT" &&
                url.pathname.endsWith("/points")
            ) {
                const committed = await fetchReal(input, options);
                if (committed.ok) {
                    await committed.body?.cancel();
                    failUpsertAfterCommit = false;
                    return Response.json({}, { status: 503 });
                }
                return committed;
            }
            if (missingPointCount && url.pathname.endsWith("/points/count"))
                return Response.json({ result: { count: 0 } });
        }
        return fetchReal(input, options);
    });
    await new Promise<void>((resolve, reject) => {
        server = app.listen(0, "127.0.0.1", (error) => (error ? reject(error) : resolve()));
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP server");
    base = "http://127.0.0.1:" + address.port;
});

afterAll(async () => {
    if (!safeDatabase) return;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
        if (qdrantUsed)
            expect((await qdrant("/delete?wait=true", { filter: scopedFilter() })).ok).toBe(true);
    } finally {
        await prisma.user.deleteMany({ where: { id: { in: users } } });
        await prisma.embeddingBudget.deleteMany();
        await prisma.$disconnect();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    }
});

it.runIf(process.env.RUN_INGESTION_TESTS === "1")(
    "imports metadata and indexes individually and in bulk with retries",
    async () => {
        const connect = await request("/api/integrations/drive/connect");
        expect(connect.status).toBe(302);
        const state = new URL(connect.headers.get("location")!).searchParams.get("state");
        identity.sessionId = "different-session";
        expect((await request("/api/integrations/drive/callback?state=" + state)).status).toBe(400);
        identity.sessionId = "integration-session";
        const declined = await request(
            "/api/integrations/drive/callback?error=access_denied&state=" + state,
        );
        expect((await declined.json()).errors[0].msg).toContain("declined");
        const replay = await request("/api/integrations/drive/callback?state=" + state);
        expect((await replay.json()).errors[0].msg).toContain("expired");

        const imported = await request("/api/documents/import", {
            fileIds: ["first", "second", "third"],
            name: "Ignored",
        });
        expect(await imported.json()).toEqual({ imported: 3 });
        const duplicate = await request("/api/documents/import", { fileIds: ["first", "first"] });
        expect(await duplicate.json()).toEqual({ imported: 0 });
        expect((await request("/api/documents/import", { fileIds: ["unsupported"] })).status).toBe(
            415,
        );
        expect((await request("/api/documents/import", { fileIds: ["denied"] })).status).toBe(404);
        expect(downloads).toBe(0);
        const listing = await (await request("/api/documents")).json();
        expect(listing).toHaveLength(3);
        expect(listing.every((row: { status: string }) => row.status === "NOT_INDEXED")).toBe(true);
        const [first, second, third] = ["first", "second", "third"].map(
            (name) =>
                listing.find((row: { name: string }) => row.name === name + ".md").id as string,
        );

        identity.userId = users[1];
        expect(await (await request("/api/documents")).json()).toEqual([]);
        expect(
            await (await request("/api/documents/enqueue", { documentIds: [first] })).json(),
        ).toEqual({ queued: [] });
        identity.userId = users[0];
        const [one, duplicateOne] = await Promise.all(
            [1, 2].map(() => request("/api/documents/enqueue", { documentIds: [first] })),
        );
        expect([...(await one.json()).queued, ...(await duplicateOne.json()).queued]).toEqual([
            first,
        ]);
        const [claimA, claimB] = await Promise.all([claimIngestionJob(), claimIngestionJob()]);
        expect([claimA, claimB].filter(Boolean)).toHaveLength(1);
        const claimed = (claimA ?? claimB)!;
        expect(claimed.doc.status).toBe("PROCESSING");
        await prisma.ingestionJob.update({
            where: { documentId: first },
            data: { lockedUntil: new Date(0) },
        });
        const recovered = (await claimIngestionJob())!;
        expect(recovered.job.claimToken).not.toBe(claimed.job.claimToken);
        await finishIngestion(claimed.job);
        expect((await prisma.document.findUniqueOrThrow({ where: { id: first } })).status).toBe(
            "PROCESSING",
        );
        await finishIngestion(recovered.job, { message: "Fixture failure", retry: false });
        expect((await prisma.document.findUniqueOrThrow({ where: { id: first } })).status).toBe(
            "FAILED",
        );

        const bulk = await request("/api/documents/enqueue", {
            documentIds: [first, second, third],
        });
        expect(new Set((await bulk.json()).queued)).toEqual(new Set([first, second, third]));
        providerFault = () => Response.json({}, { status: 429, headers: { "retry-after": "60" } });
        expect(await runIngestionOnce()).toBe(true);
        const retry = await prisma.document.findFirstOrThrow({
            where: { userId: users[0], status: "QUEUED", processingError: { not: null } },
        });
        expect(retry.status).toBe("QUEUED");
        expect(retry.processingError).toMatch(/Gemini/);
        const throttled = await prisma.ingestionJob.findUniqueOrThrow({
            where: { documentId: retry.id },
        });
        expect(throttled.attempts).toBe(0);
        expect(throttled.throttleCount).toBe(1);
        expect(throttled.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 58_000);
        expect(throttled.checkpoint).toMatchObject({ offset: 0 });
        providerFault = undefined;
        fakeTime += 61_000;
        await prisma.ingestionJob.update({
            where: { documentId: retry.id },
            data: { nextAttemptAt: new Date(0) },
        });
        missingPointCount = true;
        expect(await runIngestionOnce()).toBe(true);
        expect((await prisma.document.findUniqueOrThrow({ where: { id: retry.id } })).status).toBe(
            "QUEUED",
        );
        const partial = await (await qdrant("/scroll", { filter: scopedFilter() })).json();
        expect(partial.result.points).toHaveLength(1);
        missingPointCount = false;
        await prisma.ingestionJob.update({
            where: { documentId: retry.id },
            data: { nextAttemptAt: new Date(0) },
        });
        for (let index = 0; index < 3; index++) expect(await runIngestionOnce()).toBe(true);
        expect(providerCalls).toBe(4);
        expect(downloads).toBe(3);
        const ready = await prisma.document.findMany({
            where: { userId: users[0], status: "READY" },
        });
        expect(ready).toHaveLength(3);
        expect(
            await (await request("/api/documents/enqueue", { documentIds: [first] })).json(),
        ).toEqual({ queued: [] });

        const response = await qdrant("/scroll", {
            filter: scopedFilter(),
            with_payload: true,
            with_vector: true,
        });
        expect(response.ok).toBe(true);
        const { result } = await response.json();
        expect(result.points).toHaveLength(3);
        expect(
            result.points.some((point: { id: string }) => point.id === partial.result.points[0].id),
        ).toBe(true);
        for (const point of result.points) {
            expect(point.vector).toHaveLength(3072);
            expect(point.payload).toMatchObject({
                chunkId: point.id,
                userId: users[0],
                headings: ["Heading"],
                rawText: "A sample document for indexing.",
                sourceItems: [{ reference: "#/texts/1", label: "text", provenance: [] }],
            });
            expect(point.payload.revision).toBe(
                ready.find(({ id }) => id === point.payload.documentId)?.revision,
            );
        }
    },
    90_000,
);

it.runIf(process.env.RUN_INGESTION_TESTS === "1")(
    "streams plain text through Docling's Markdown backend",
    async () => {
        const chunks = await chunkDocument(
            doc("A plain text fixture."),
            "md",
            "txt",
            AbortSignal.timeout(30_000),
        );
        expect(chunks[0].rawText).toBe("A plain text fixture.");
        expect(chunks[0].pageNumbers).toEqual([]);
    },
    35_000,
);

async function queueFixture(fileId: string) {
    expect((await request("/api/documents/import", { fileIds: [fileId] })).ok).toBe(true);
    const document = await prisma.document.findUniqueOrThrow({
        where: { userId_driveFileId: { userId: users[0], driveFileId: fileId } },
    });
    expect((await request("/api/documents/enqueue", { documentIds: [document.id] })).ok).toBe(true);
    return document.id;
}

async function makeDue(documentId: string) {
    await prisma.ingestionJob.update({
        where: { documentId },
        data: { nextAttemptAt: new Date(0) },
    });
}

it.runIf(process.env.RUN_INGESTION_TESTS === "1")(
    "resumes a multi-batch document after 429 and recovers a committed Qdrant write after a lost claim",
    async () => {
        const id = await queueFixture("multibatch");
        const initialDownloads = downloads;
        const start = providerCalls;
        inputs = [];
        providerFault = () =>
            providerCalls === start + 3
                ? Response.json(
                      {
                          error: {
                              details: [
                                  {
                                      "@type": "type.googleapis.com/google.rpc.RetryInfo",
                                      retryDelay: "45s",
                                  },
                              ],
                          },
                      },
                      { status: 429 },
                  )
                : undefined;
        expect(await runIngestionOnce()).toBe(true);
        const checkpoint = await prisma.ingestionJob.findUniqueOrThrow({
            where: { documentId: id },
        });
        expect(checkpoint.checkpoint).toMatchObject({ offset: 2 });
        expect(checkpoint.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 43_000);
        expect((await prisma.document.findUniqueOrThrow({ where: { id } })).status).toBe("QUEUED");

        providerFault = undefined;
        fakeTime += 46_000;
        await makeDue(id);
        failUpsertAfterCommit = true;
        expect(await runIngestionOnce()).toBe(true);
        const pending = await prisma.ingestionJob.findUniqueOrThrow({ where: { documentId: id } });
        expect(pending.checkpoint).toMatchObject({
            offset: 2,
            pendingVectors: [expect.any(Array)],
        });
        expect((await prisma.document.findUniqueOrThrow({ where: { id } })).status).toBe("QUEUED");

        await makeDue(id);
        const abandoned = await claimIngestionJob();
        expect(abandoned?.job.documentId).toBe(id);
        await prisma.ingestionJob.update({
            where: { documentId: id },
            data: { lockedUntil: new Date(0) },
        });
        expect(await runIngestionOnce()).toBe(true);
        expect((await prisma.document.findUniqueOrThrow({ where: { id } })).status).toBe("READY");
        expect(await prisma.ingestionJob.findUnique({ where: { documentId: id } })).toBeNull();
        expect(downloads - initialDownloads).toBe(1);
        expect(providerCalls - start).toBe(5);
        expect(inputs[2]).toBe(inputs[3]);
        expect(new Set(inputs).size).toBe(4);
    },
    60_000,
);

it.runIf(process.env.RUN_INGESTION_TESTS === "1")(
    "fails an invalid key once and defers daily quota without consuming attempts or calling Gemini for other jobs",
    async () => {
        const auth = await queueFixture("auth-failure");
        const calls = providerCalls;
        providerFault = () =>
            Response.json(
                {
                    error: {
                        details: [
                            {
                                "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                                reason: "API_KEY_INVALID",
                            },
                        ],
                    },
                },
                { status: 400 },
            );
        expect(await runIngestionOnce()).toBe(true);
        const failed = await prisma.document.findUniqueOrThrow({ where: { id: auth } });
        expect(failed.status).toBe("FAILED");
        expect(failed.processingError).toContain("authentication");
        expect(providerCalls - calls).toBe(1);
        expect(await prisma.ingestionJob.findUnique({ where: { documentId: auth } })).toBeNull();

        const daily = await queueFixture("daily-quota");
        providerFault = () =>
            Response.json(
                {
                    error: {
                        details: [
                            {
                                "@type": "type.googleapis.com/google.rpc.QuotaFailure",
                                violations: [
                                    { quotaId: "EmbedContentPerDayPerProjectPerModel-FreeTier" },
                                ],
                            },
                            {
                                "@type": "type.googleapis.com/google.rpc.RetryInfo",
                                retryDelay: "1s",
                            },
                        ],
                    },
                },
                { status: 429 },
            );
        expect(await runIngestionOnce()).toBe(true);
        const deferred = await prisma.ingestionJob.findUniqueOrThrow({
            where: { documentId: daily },
        });
        expect(deferred.attempts).toBe(0);
        expect(deferred.throttleCount).toBe(1);
        const pacificHour = new Intl.DateTimeFormat("en-GB", {
            timeZone: "America/Los_Angeles",
            hour: "2-digit",
            hourCycle: "h23",
        });
        expect(pacificHour.format(deferred.nextAttemptAt)).toBe("00");
        expect(
            (await prisma.document.findUniqueOrThrow({ where: { id: daily } })).processingError,
        ).toContain("daily quota");

        const another = await queueFixture("queued-during-daily-quota");
        providerFault = undefined;
        const quotaCalls = providerCalls;
        expect(await runIngestionOnce()).toBe(true);
        expect(providerCalls).toBe(quotaCalls);
        const waiting = await prisma.ingestionJob.findUniqueOrThrow({
            where: { documentId: another },
        });
        expect(waiting.nextAttemptAt).toEqual(deferred.nextAttemptAt);
        expect(waiting.attempts).toBe(0);
        expect((await prisma.document.findUniqueOrThrow({ where: { id: another } })).status).toBe(
            "QUEUED",
        );
    },
    45_000,
);
